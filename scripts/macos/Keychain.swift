import Foundation
import Security
import CryptoKit

// stdin/stdout only. Never send credentials in arguments, environment or diagnostics.
enum Failure: Error { case inaccessible }
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "cc.anyall.fuel.relay.v1",
    kSecAttrAccount as String: "FUEL Free local encryption key"
]
func key(create: Bool) throws -> SymmetricKey {
    var read = query
    read[kSecReturnData as String] = true
    read[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(read as CFDictionary, &item)
    if status == errSecItemNotFound && create {
        let generated = SymmetricKey(size: .bits256)
        var insert = query
        insert[kSecValueData as String] = generated.withUnsafeBytes { Data($0) }
        insert[kSecAttrLabel as String] = "FUEL Free · API"
        let result = SecItemAdd(insert as CFDictionary, nil)
        guard result == errSecSuccess || result == errSecDuplicateItem else { throw Failure.inaccessible }
        return try key(create: false)
    }
    guard status == errSecSuccess, let bytes = item as? Data, bytes.count == 32 else { throw Failure.inaccessible }
    return SymmetricKey(data: bytes)
}
do {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard !input.isEmpty, input.count <= 131072 else { throw Failure.inaccessible }
    let output: Data
    switch CommandLine.arguments.dropFirst().first {
    case "seal":
        guard let data = try AES.GCM.seal(input, using: key(create: true)).combined else { throw Failure.inaccessible }
        output = data
    case "open":
        output = try AES.GCM.open(AES.GCM.SealedBox(combined: input), using: key(create: false))
    default: throw Failure.inaccessible
    }
    FileHandle.standardOutput.write(output)
} catch { exit(1) }
