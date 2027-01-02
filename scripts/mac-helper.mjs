import {execFileSync} from 'node:child_process'
import {rmSync} from 'node:fs'
if (process.platform === 'darwin') {
  execFileSync('/bin/bash',['scripts/macos/universal.sh','scripts/macos/Keychain.swift','dist/fuel-keychain'],{stdio:'inherit'})
} else rmSync('dist/fuel-keychain',{force:true})
