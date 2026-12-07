/**
 * One isolated Squads v4 drill environment running inside LiteSVM.
 *
 * Everything here is a real, signed Solana transaction executed by the pinned
 * Squads program binary (fixtures/squads-program.so). Nothing is mocked:
 * balances, members and spending limits are always read back from account state.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { LiteSVM, FailedTransactionMetadata } from "litesvm";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  type AccountInfo,
  type TransactionInstruction,
} from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import bs58 from "bs58";
import { decodeTxError, type TxError } from "./errors.js";

const { Permission, Permissions } = multisig.types;

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures");
export const SQUADS_PROGRAM_ID = new PublicKey("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf");

export type Role = "admin1" | "admin2" | "automation";
export type ConfigActionName = "remove_member" | "remove_spending_limit";
export type PaymentTarget = "allowed" | "other";

export interface DrillConfig {
  /** Spending limit only allows paying the single allowed recipient. */
  recipientRestricted: boolean;
  /** Fake SOL put in vault #0. */
  vaultSol: number;
  /** One-time spending limit given to the automation key. */
  limitSol: number;
}

export const DEFAULT_CONFIG: DrillConfig = { recipientRestricted: true, vaultSol: 10, limitSol: 1 };

export interface TxResult {
  ok: boolean;
  signature: string;
  error: TxError | null;
  logs: string[];
}

export interface MemberView {
  role: Role | "unknown";
  address: string;
  permissions: { initiate: boolean; vote: boolean; execute: boolean };
}

export interface SpendingLimitView {
  address: string;
  members: string[];
  destinations: string[];
  amountLamports: string;
  remainingLamports: string;
  period: "OneTime" | "Day" | "Week" | "Month";
}

export interface ProposalView {
  index: number;
  status: string;
  approved: string[];
  rejected: string[];
}

export interface ChainSnapshot {
  vaultLamports: string;
  threshold: number;
  timeLock: number;
  transactionIndex: number;
  staleTransactionIndex: number;
  members: MemberView[];
  /** null once the spending limit account has been closed (revoked). */
  spendingLimit: SpendingLimitView | null;
}

const PERIOD_NAMES = ["OneTime", "Day", "Week", "Month"] as const;

function toBig(x: unknown): bigint {
  return BigInt((x as { toString(): string }).toString());
}

function solToLamports(sol: number): bigint {
  return BigInt(Math.round(sol * LAMPORTS_PER_SOL));
}

export class SquadsDrill {
  readonly svm: LiteSVM;
  readonly config: DrillConfig;
  readonly admins: { admin1: Keypair; admin2: Keypair };
  readonly automation: Keypair;
  readonly allowedRecipient: PublicKey;
  readonly otherRecipient: PublicKey;
  readonly multisigPda: PublicKey;
  readonly vaultPda: PublicKey;
  readonly spendingLimitPda: PublicKey;
  /** Signatures of the setup transactions (multisig create, limit grant). */
  readonly setupTxs: { label: string; result: TxResult }[] = [];

  private constructor(config: DrillConfig) {
    this.config = config;
    this.svm = new LiteSVM().withSigverify(true).withBlockhashCheck(true);
    this.admins = { admin1: Keypair.generate(), admin2: Keypair.generate() };
    this.automation = Keypair.generate();
    this.allowedRecipient = Keypair.generate().publicKey;
    this.otherRecipient = Keypair.generate().publicKey;

    const createKey = Keypair.generate();
    [this.multisigPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
    [this.vaultPda] = multisig.getVaultPda({ multisigPda: this.multisigPda, index: 0 });
    const limitKey = Keypair.generate().publicKey;
    [this.spendingLimitPda] = multisig.getSpendingLimitPda({ multisigPda: this.multisigPda, createKey: limitKey });

    this.bootstrap(createKey, limitKey);
  }

  static create(config: Partial<DrillConfig> = {}): SquadsDrill {
    const full: DrillConfig = {
      recipientRestricted: Boolean(config.recipientRestricted ?? DEFAULT_CONFIG.recipientRestricted),
      vaultSol: Number(config.vaultSol ?? DEFAULT_CONFIG.vaultSol),
      limitSol: Number(config.limitSol ?? DEFAULT_CONFIG.limitSol),
    };
    for (const k of ["vaultSol", "limitSol"] as const)
      if (!(full[k] > 0 && full[k] <= 1_000_000)) throw new Error(`${k} must be between 0 and 1,000,000`);
    return new SquadsDrill(full);
  }

  // ---------------------------------------------------------------- setup

  private bootstrap(createKey: Keypair, limitKey: PublicKey) {
    const svm = this.svm;
    svm.addProgramFromFile(SQUADS_PROGRAM_ID, join(FIXTURES, "squads-program.so"));

    const cfgJson = JSON.parse(readFileSync(join(FIXTURES, "squads-program-config.json"), "utf8"));
    const cfgAddress = new PublicKey(cfgJson.pubkey);
    const cfgAccount = {
      lamports: Number(cfgJson.account.lamports),
      data: Buffer.from(cfgJson.account.data[0], "base64"),
      owner: new PublicKey(cfgJson.account.owner),
      executable: false,
      rentEpoch: 0,
    };
    svm.setAccount(cfgAddress, cfgAccount);
    const [programConfig] = multisig.accounts.ProgramConfig.fromAccountInfo(cfgAccount);

    // Fee money for every signer (kept apart from the vault so vault deltas are pure transfers).
    for (const kp of [this.admins.admin1, this.admins.admin2, this.automation]) {
      svm.airdrop(kp.publicKey, 5n * BigInt(LAMPORTS_PER_SOL));
    }
    svm.airdrop(createKey.publicKey, BigInt(LAMPORTS_PER_SOL));
    // Recipients get rent-exempt balances so small transfers never fail on rent.
    for (const r of [this.allowedRecipient, this.otherRecipient, programConfig.treasury]) {
      svm.airdrop(r, BigInt(LAMPORTS_PER_SOL));
    }

    const { admin1, admin2 } = this.admins;
    const create = this.send(
      [
        multisig.instructions.multisigCreateV2({
          treasury: programConfig.treasury,
          creator: admin1.publicKey,
          multisigPda: this.multisigPda,
          configAuthority: null,
          threshold: 2,
          members: [
            { key: admin1.publicKey, permissions: Permissions.all() },
            { key: admin2.publicKey, permissions: Permissions.all() },
            // Automation key: may only execute already-approved work. No initiate / vote.
            { key: this.automation.publicKey, permissions: Permissions.fromPermissions([Permission.Execute]) },
          ],
          timeLock: 0,
          createKey: createKey.publicKey,
          rentCollector: null,
        }),
      ],
      [admin1, createKey],
    );
    this.assertSetup("multisig_create", create);

    // Fund the vault (plain system transfer from a funder).
    const funder = Keypair.generate();
    svm.airdrop(funder.publicKey, solToLamports(this.config.vaultSol) + BigInt(LAMPORTS_PER_SOL));
    const fund = this.send(
      [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: this.vaultPda, lamports: solToLamports(this.config.vaultSol) })],
      [funder],
    );
    this.assertSetup("vault_fund", fund);

    // Grant the spending limit through a real 2-of-2 config transaction.
    const index = this.nextIndex();
    const grant = this.send(
      [
        multisig.instructions.configTransactionCreate({
          multisigPda: this.multisigPda,
          transactionIndex: index,
          creator: admin1.publicKey,
          actions: [
            {
              __kind: "AddSpendingLimit",
              createKey: limitKey,
              vaultIndex: 0,
              mint: PublicKey.default,
              amount: Number(solToLamports(this.config.limitSol)),
              period: multisig.types.Period.OneTime,
              members: [this.automation.publicKey],
              destinations: this.config.recipientRestricted ? [this.allowedRecipient] : [],
            },
          ],
        }),
        multisig.instructions.proposalCreate({ multisigPda: this.multisigPda, transactionIndex: index, creator: admin1.publicKey }),
        multisig.instructions.proposalApprove({ multisigPda: this.multisigPda, transactionIndex: index, member: admin1.publicKey }),
        multisig.instructions.proposalApprove({ multisigPda: this.multisigPda, transactionIndex: index, member: admin2.publicKey }),
        multisig.instructions.configTransactionExecute({
          multisigPda: this.multisigPda,
          transactionIndex: index,
          member: admin1.publicKey,
          rentPayer: admin1.publicKey,
          spendingLimits: [this.spendingLimitPda],
        }),
      ],
      [admin1, admin2],
    );
    this.assertSetup("spending_limit_grant", grant);
  }

  private assertSetup(label: string, result: TxResult) {
    this.setupTxs.push({ label, result });
    if (!result.ok) throw new Error(`drill setup failed at ${label}: ${result.error?.message ?? "unknown"}`);
  }

  // ---------------------------------------------------------- tx plumbing

  /** Sign and execute a transaction. The first signer pays the fee. */
  send(ixs: TransactionInstruction[], signers: Keypair[]): TxResult {
    this.svm.expireBlockhash(); // fresh blockhash -> identical retries are distinct txs
    const tx = new Transaction();
    tx.recentBlockhash = this.svm.latestBlockhash();
    tx.feePayer = signers[0].publicKey;
    tx.add(...ixs);
    tx.sign(...signers);
    const signature = bs58.encode(tx.signature!);
    const res = this.svm.sendTransaction(tx);
    if (res instanceof FailedTransactionMetadata) {
      const logs = res.meta().logs();
      return { ok: false, signature, error: decodeTxError(res, logs), logs };
    }
    return { ok: true, signature, error: null, logs: res.logs() };
  }

  key(role: Role): Keypair {
    return role === "automation" ? this.automation : this.admins[role];
  }

  roleOf(address: PublicKey | string): Role | "unknown" {
    const a = address.toString();
    if (a === this.admins.admin1.publicKey.toBase58()) return "admin1";
    if (a === this.admins.admin2.publicKey.toBase58()) return "admin2";
    if (a === this.automation.publicKey.toBase58()) return "automation";
    return "unknown";
  }

  private nextIndex(): bigint {
    return toBig(this.readMultisig().transactionIndex) + 1n;
  }

  // ----------------------------------------------------- response actions

  /** Create a config transaction + proposal for the given response actions. Proposer does not auto-approve. */
  propose(actions: ConfigActionName[], proposer: Role): { index: number; result: TxResult } {
    const index = this.nextIndex();
    const squadsActions = actions.map((a): multisig.types.ConfigAction =>
      a === "remove_member"
        ? { __kind: "RemoveMember", oldMember: this.automation.publicKey }
        : { __kind: "RemoveSpendingLimit", spendingLimit: this.spendingLimitPda },
    );
    const creator = this.key(proposer);
    const result = this.send(
      [
        multisig.instructions.configTransactionCreate({
          multisigPda: this.multisigPda,
          transactionIndex: index,
          creator: creator.publicKey,
          actions: squadsActions,
        }),
        multisig.instructions.proposalCreate({ multisigPda: this.multisigPda, transactionIndex: index, creator: creator.publicKey }),
      ],
      [creator],
    );
    return { index: Number(index), result };
  }

  approve(index: number, role: Role): TxResult {
    const kp = this.key(role);
    return this.send(
      [multisig.instructions.proposalApprove({ multisigPda: this.multisigPda, transactionIndex: BigInt(index), member: kp.publicKey })],
      [kp],
    );
  }

  execute(index: number, role: Role, touchesSpendingLimit: boolean): TxResult {
    const kp = this.key(role);
    return this.send(
      [
        multisig.instructions.configTransactionExecute({
          multisigPda: this.multisigPda,
          transactionIndex: BigInt(index),
          member: kp.publicKey,
          rentPayer: kp.publicKey,
          spendingLimits: touchesSpendingLimit ? [this.spendingLimitPda] : undefined,
        }),
      ],
      [kp],
    );
  }

  /** The (possibly compromised) automation key tries to pay out of the vault via its spending limit. */
  spend(target: PaymentTarget, amountSol: number): TxResult & { destination: string } {
    const destination = target === "allowed" ? this.allowedRecipient : this.otherRecipient;
    const result = this.send(
      [
        multisig.instructions.spendingLimitUse({
          multisigPda: this.multisigPda,
          member: this.automation.publicKey,
          spendingLimit: this.spendingLimitPda,
          vaultIndex: 0,
          amount: Number(solToLamports(amountSol)),
          decimals: 9,
          destination,
        }),
      ],
      [this.automation],
    );
    return { ...result, destination: destination.toBase58() };
  }

  // --------------------------------------------------------------- reads

  private accountInfo(address: PublicKey): AccountInfo<Buffer> | null {
    const acc = this.svm.getAccount(address);
    if (!acc || acc.lamports === 0) return null;
    return { ...acc, data: Buffer.from(acc.data) };
  }

  readMultisig(): multisig.accounts.Multisig {
    const info = this.accountInfo(this.multisigPda);
    if (!info) throw new Error("multisig account missing");
    return multisig.accounts.Multisig.fromAccountInfo(info)[0];
  }

  readSpendingLimit(): multisig.accounts.SpendingLimit | null {
    const info = this.accountInfo(this.spendingLimitPda);
    if (!info || !info.owner.equals(SQUADS_PROGRAM_ID)) return null;
    return multisig.accounts.SpendingLimit.fromAccountInfo(info)[0];
  }

  readProposal(index: number): ProposalView | null {
    const [pda] = multisig.getProposalPda({ multisigPda: this.multisigPda, transactionIndex: BigInt(index) });
    const info = this.accountInfo(pda);
    if (!info) return null;
    const p = multisig.accounts.Proposal.fromAccountInfo(info)[0];
    return {
      index,
      status: p.status.__kind,
      approved: p.approved.map((k) => k.toBase58()),
      rejected: p.rejected.map((k) => k.toBase58()),
    };
  }

  balance(address: PublicKey): bigint {
    return this.svm.getBalance(address) ?? 0n;
  }

  vaultLamports(): bigint {
    return this.balance(this.vaultPda);
  }

  snapshot(): ChainSnapshot {
    const ms = this.readMultisig();
    const sl = this.readSpendingLimit();
    const P = multisig.types.Permissions;
    return {
      vaultLamports: this.vaultLamports().toString(),
      threshold: ms.threshold,
      timeLock: ms.timeLock,
      transactionIndex: Number(toBig(ms.transactionIndex)),
      staleTransactionIndex: Number(toBig(ms.staleTransactionIndex)),
      members: ms.members.map((m) => ({
        role: this.roleOf(m.key),
        address: m.key.toBase58(),
        permissions: {
          initiate: P.has(m.permissions, Permission.Initiate),
          vote: P.has(m.permissions, Permission.Vote),
          execute: P.has(m.permissions, Permission.Execute),
        },
      })),
      spendingLimit: sl && {
        address: this.spendingLimitPda.toBase58(),
        members: sl.members.map((k) => k.toBase58()),
        destinations: sl.destinations.map((k) => k.toBase58()),
        amountLamports: toBig(sl.amount).toString(),
        remainingLamports: toBig(sl.remainingAmount).toString(),
        period: PERIOD_NAMES[sl.period],
      },
    };
  }

  addresses() {
    return {
      programId: SQUADS_PROGRAM_ID.toBase58(),
      multisig: this.multisigPda.toBase58(),
      vault: this.vaultPda.toBase58(),
      spendingLimit: this.spendingLimitPda.toBase58(),
      admin1: this.admins.admin1.publicKey.toBase58(),
      admin2: this.admins.admin2.publicKey.toBase58(),
      automation: this.automation.publicKey.toBase58(),
      allowedRecipient: this.allowedRecipient.toBase58(),
      otherRecipient: this.otherRecipient.toBase58(),
    };
  }
}
