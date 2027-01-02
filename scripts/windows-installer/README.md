# FUEL Free 1.1.3 Windows x64 setup

The WinForms front end uses the existing CLI scripts. Build from the repository root on Windows x64 with .NET Framework 4.8 and the Framework64 C# compiler. Run the normal parser build first to populate dist/parser with the two upstream license files. Use the exact v1.1.3 release TGZ, not a fresh npm pack of this branch.

~~~powershell
.\scripts\windows-installer\build-setup.ps1 -Package .\dsh-fuel-1.1.3.tgz -OutputDirectory "$PWD\out"
~~~

The build checks the input SHA-256. The output is unsigned. Record the output hash for each build. Package name, digest, assembly metadata, installer allowlist and documentation must be reviewed together for new versions. Verify the embedded scripts, eight notices and TGZ before delivery. Test upgrades in a disposable profile. The normal GUI always targets desktop and offers a graceful, non-forced Windows Restart Manager shutdown of the identified desktop process after explicit user action.
