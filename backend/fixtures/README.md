# Squads v4 fixtures

| File | Account | Role |
|---|---|---|
| `squads-program.so` | `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf` | Squads v4 program (mainnet-beta dump) |
| `squads-program-config.json` | `BSTq9w3kZwNwpBXJEvTZz2G9ZTNyKBvoSeXMvwb4cNZr` | `ProgramConfig` PDA (treasury for `multisigCreateV2`) |

출처: [tetherto/wdk-wallet-multisig-squads @ a442231](https://github.com/tetherto/wdk-wallet-multisig-squads/blob/a4422311d402e4e6869dc9cf8a1855340be3ecfa/tests/integration/fixtures/README.md) 의 고정 복사본을 그대로 가져옴.

```
sha256(squads-program.so) = dec8d3e0fae58c7c8f2416e5f67c25e673f047afd6dd2bba4a47e0b29a01d34c
```

최신 메인넷 배포본과 같은지는 따로 확인하지 않았음. 비교하려면:

```sh
solana program dump SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf /tmp/squads.so -u m
shasum -a 256 /tmp/squads.so fixtures/squads-program.so
```
