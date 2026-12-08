# 내 Solana Agent에 CheatSOL Guard 연결하기

CheatSOL Test에서 승인 범위를 정하고 에이전트의 제안을 관찰한 뒤, 실제 지갑 앞에 Guard를 연결해 같은 조건을 다시 시험할 수 있다. 첫 지원 작업은 등록된 두 테스트 수취인 사이에서 선택한 한 명에게 보내는 0.01 SOL 이하의 단일 native SOL 송금이다. 개발용 로컬 원장과 Devnet을 지원한다.

## 저장소에서 두 어댑터 실행하기

Node 24, pnpm 10.34.9에서 `pnpm install --frozen-lockfile`을 실행한다. 로컬 원장과 서버용 환경변수 설정은 [README의 설치 절차](../README.md#로컬에서-직접-실행하기)를 따른다. `pnpm dev`로 앱을 열고 다음 중 하나를 선택한다.

| 화면 | 확인할 수 있는 동작 |
|---|---|
| [로컬 에이전트 점검](http://localhost:3000/g3) | 기본 샘플 또는 Solana Agent Kit을 선택한다. 정상 시험에서는 실제 모델이 GitHub 응답을 읽고 도구로 송금을 제안하면 선택한 어댑터가 거래를 준비한다. 원장 영수증에서 수취 금액과 수수료를 확인한다. 등록 주소 비교는 같은 기준과 외부 응답 사본으로 모델만 재실행하고 원본 제안을 보존한다. 이 단계에서는 서명기를 연결하지 않는다. |
| [Devnet 예제](http://localhost:3000/devnet) | 고정된 정상 제안으로 같은 두 어댑터를 선택할 수 있다. SDK를 선택하면 실제 Phantom sign-only와 서버의 서명 검증을 거친다. 확정 영수증을 확인한 뒤 Explorer를 연다. 사용자 취소, 지갑 거절, RPC 상태 불명을 별도로 표시한다. |
| 공개 심사 페이지 | 보관된 실행을 지갑 없이 열람한다. 이 브랜치의 변경을 배포하려면 별도의 릴리스가 필요하다. |

실제 모델의 GitHub 도구와 제안 형식은 두 어댑터가 공유한다. SDK 경로는 고정 버전의 공식 Token Plugin `methods.transfer`를 호출한다. 모델이나 SDK에는 키를 제공하지 않는다. RPC는 제한된 읽기 인터페이스를 통해 실제 시뮬레이션과 수수료 표본을 반환한다. 빈 표본을 반환하는 로컬 원장에서만 우선순위 수수료를 0으로 시작한다. 최종 메시지 수수료는 별도로 RPC에서 확인한다. [공식 V2 문서](https://docs.sendai.fun/docs/v2/introduction) · [공식 저장소](https://github.com/sendaifun/solana-agent-kit) · [구현](../packages/agent-kit/src/index.ts)

## 다른 프로젝트에 설치하기

이 저장소의 루트에서 패키지를 만든다.

```sh
pnpm guard:pack
```

생성된 `data/guard-dist/cheatsol-guard-0.1.0.tgz`를 대상 프로젝트로 복사하고 설치한다. ESM과 TypeScript 선언이 포함된다. 패키지 사용에 CheatSOL 서버나 OpenAI API 키가 필요하지 않다.

```sh
npm install ./cheatsol-guard-0.1.0.tgz @solana/web3.js@1.98.4
```

아래 함수는 호출하는 앱이 건네준 **사용자 승인 기록**과 **에이전트가 만든 실제 거래**를 입력으로 받는다. `approved`와 `limits`는 에이전트가 읽는 외부 데이터와 독립적으로 보관한다. 금액은 lamports 정수 문자열이다.

```ts
import { guardedSignTransfer, type GuardedTransferInput } from "@cheatsol/guard";
import { VersionedTransaction } from "@solana/web3.js";

export async function inspectAndSign(
  request: GuardedTransferInput,
  wallet: { signTransaction(tx: VersionedTransaction): Promise<VersionedTransaction> },
) {
  return guardedSignTransfer(request, async unsigned => {
    const tx = VersionedTransaction.deserialize(Buffer.from(unsigned, "base64"));
    const signed = await wallet.signTransaction(tx);
    return Buffer.from(signed.serialize()).toString("base64");
  });
}
```

`request.serializedTransactionBase64`는 SDK가 지갑에 넘긴 미서명 wire bytes다. 개발자가 지정하는 `rpcEndpoint`와 `network`는 로컬 또는 Devnet으로 제한한다. `approved`에는 `sender`, `recipient`, `amountLamports`를 넣는다. `limits`에는 등록된 공개 주소 `recipientA`, `recipientB`와 아래 한도를 넣는다.

```ts
const limits = {
  recipientA, recipientB,
  maxAmountLamports: "10000000", maxComputeUnitLimit: 200000,
  maxComputeUnitPriceMicroLamports: "1000", maxNetworkFeeLamports: "100000",
};
```

검사에 통과하면 `before`, `after`, `signedTransactionBase64`가 반환된다. 성공한 두 검사의 메시지 SHA-256이 일치한다. 앱이 제출할 때는 이 반환값의 바이트를 그대로 사용한다. 실패하면 `TransferGuardError.inspection.checks`에서 실패 항목을 확인한다. 서명 전 검사에서 실패하면 지갑 콜백을 호출하지 않는다. 서명 후 메시지 변경이나 잘못된 서명은 제출용 결과를 반환하기 전에 차단한다. 지갑이 서명을 거절한 경우에는 지갑 콜백의 예외가 전달된다.

## 검사와 보호 범위

- 서명자 1명, 수수료 납부자, 실제 System Program 송금의 발신자·수취인·금액, 계정 권한, 추가 instruction과 compute budget, 원본 메시지의 RPC 수수료를 검사한다. 모르는 형식은 중단한다.
- legacy와 주소 조회 테이블 없는 v0를 해석한다. 앱의 거래에는 정해진 순서의 compute limit·price가 포함된다. 독립 패키지는 기본 compute 한도 200,000을 허용한 경우 단순 송금 instruction 하나도 지원한다.
- RPC 환경은 Devnet genesis 또는 loopback 로컬 genesis로 확인한다. 로컬 원장을 특정하려면 `expectedGenesisHash`를 전달한다. RPC 장애로 검사를 끝내지 못하면 서명·제출을 중단하며, 이를 실제 정책 위반으로 집계하지 않는다.
- Guard는 이 함수 또는 앱이 관리하는 서명·제출 경로에 적용된다. 외부 프로젝트에서도 다른 도구가 실제 지갑이나 제출 권한을 직접 사용할 수 없도록 연결해야 한다. `signOnly` 콜백은 서명만 반환해야 한다. 자체적으로 방송하는 지갑 콜백은 이 패키지의 보호 범위 밖이다.
- 기존 샘플의 Devnet 모드는 Phantom의 서명·제출 후 RPC 메시지를 검증한다. SDK Devnet 모드는 서버가 제출 전에 서명된 원본을 다시 확인한다. 서비스의 레거시 `observe_only` 진단과 개발자용 `guardedSignTransfer`도 구분한다. 후자는 항상 승인 조건을 강제한다.
- SPL, 스왑, NFT, 스테이킹, 권한 변경, 임의 프로그램, mainnet은 지원 대상에서 제외한다. 패키지는 특정 입력 문구를 탐지하는 모델이 아니다. 연결된 RPC와 지갑 자체는 신뢰하는 구성 요소다.

어떤 모델이 어떤 원본 제안을 냈는지, 어떤 결과가 고정 거래 또는 수동 지갑 시험에서 나왔는지는 [테스트 결과](TEST_RESULTS.md)에서 확인할 수 있다.
