# Evidence: MC-INTEGRATION-007B

All evidence is synthetic or fictional, produced locally on 2026-12-14. It contains no genuine financial records and no secrets. Local user paths are replaced by `<projects>`.

| File | What it shows |
|---|---|
| `verify-full.txt` | `npm run verify` on the final code: secrets OK, l10n 54/21, lint, typecheck, 337 passed / 2 skipped, Worker build |
| `receipt-acceptance-32/` | 32-fixture synthetic receipt acceptance (production reader in an isolated child process): 14 / 9 / 4 / 5, 0 incorrect unflagged |
| `fictional-19/` | 19 eligible fictional fixtures in an isolated in-memory Worker with mock Telegram, EN and AM: 19/19 each. Opaque ids only; expected labels stay in the restricted report in `private-qa/` |
| `android-qa-0.3.0-after-upgrade.png` | Emulator, QA app 0.3.0 after `adb install -r` over 0.2.0: still paired (…24cri3), new "Messages checked" row (1 SMS seen, an ordinary message, ignored), notification access off |

APK build (`./gradlew --no-daemon :parser:test :app:assembleSyntheticDebug :app:assembleProductionRelease`, Gradle 8.14.3, JDK 17.0.20, SDK `G:\Android\SDK`): BUILD SUCCESSFUL; Kotlin tests 18/18. Files, checksums and signing are in report §I and in `artifacts/mc-integration-007b/APK-SHA256.txt` (main checkout, git-ignored).
