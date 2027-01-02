# FUEL · Desktop guide

FUEL is an independent MIT-licensed plugin for DeepSeek Harness. The 1.1.7 build is for testing. [Stable downloads](https://github.com/EA-Studio-SHARK/fuel-free/releases/latest) are separate. Check the version and checksum of the exact build you received. Never disable system protection to install it.

## Install or upgrade

The test build supports Harness 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.4 and 0.4.0-rc.2. Launch Desktop once and save your work. Compare the version shown by Setup to the supported list. If it is missing or incompatible, check the installation location and use a compatible build. Do not force the plugin into a different profile.

- Windows x64. Run the unsigned EXE. Choose Install or update, or Quit and install. If the host stays open, quit from the tray. A ZIP must be extracted before use.
- macOS 13 or newer. Open the universal DMG and run FUEL Free Setup. Keep the app in Applications or your user Applications folder. This installer lacks Developer ID signing and notarization. If blocked, stop. The Windows TGZ lacks the Mac Keychain helper. Intel hardware and automatic quit and relaunch in a signed-in session remain unverified.

## First use

Open FUEL in the Harness sidebar. Review privacy and licenses. The local check uses a synthetic example and makes no model call. For real usage, select a period with activity in this profile. An empty view can mean no calls yet, an active filter, or a provider that did not return usage. Check the date range and model before retrying. Calls may incur charges.

In Overview, select a peak and inspect the session and turn. Compare input, cache and output. Missing usage and missing prices are unknown. Settings applies rate changes to future calls. The provider bill is authoritative. The optional public tariff is for supported DeepSeek API models, not account balances. It contacts the public pricing page for automatic checks or when you request a manual refresh. A snapshot expires after 30 days. After 2027 supply verified Chinese holiday dates for the entire year in Settings or use a fixed manual rate. An incomplete calendar can distort estimates.

Try Balanced in API Routing for verbose test logs. Turn it off when you need exact output. Recheck REUSE findings against changed files. Verify model, endpoint, quality and final cost. Budget alerts do not guarantee a cap.

## Privacy, uninstall and recovery

Session metadata, usage, optional REUSE excerpts and settings are stored locally. Excerpts may enter model context. External API calls send credentials and content to your selected provider. Public price checks send no project content or API keys. External links open only on request. Feedback is optional.

For saved API credentials Windows uses DPAPI and Mac uses Keychain. Other clients, old databases and backups may retain plaintext. Keep them private. Never share a database, raw log or key. Revoking a key requires action at its provider.

Reopen the installer and choose Uninstall FUEL. History, backups and Mac Keychain data remain available for reinstall. If an operation fails, preserve the latest backup in the fuel-backups directory under DSH_HOME (default ~/.dsh). Quit Harness, keep a copy of current settings and check backup-scope.json on Windows or files.txt on Mac. Restore only selected files from a known matching backup. Never replace the entire profile. Deleting the FUEL Free · API Keychain item prevents reading prior ciphertext. Remove only FUEL data after confirming no recovery is needed.

## Support

[Issues](https://github.com/EA-Studio-SHARK/fuel-free/issues) for redacted steps. [Security reporting](https://github.com/EA-Studio-SHARK/fuel-free/security/advisories/new) for vulnerabilities. [Enterprise needs](enterprise.md) are collected voluntarily. No activation, group membership or payment is required.
