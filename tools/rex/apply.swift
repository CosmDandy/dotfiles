import Foundation

struct InvalidPreferences: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

typealias Theme = [String: Any]

func apply(to domain: CFString) throws {
    let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    let settings = try JSONSerialization.jsonObject(with: Data(contentsOf: folder.appendingPathComponent("settings.json")))
    let themes = try JSONSerialization.jsonObject(with: Data(contentsOf: folder.appendingPathComponent("themes.json")))
    guard var desired = settings as? [String: Any], let managed = themes as? [Theme] else {
        throw InvalidPreferences("Invalid Rex settings or themes")
    }

    let user = kCFPreferencesCurrentUser
    let host = kCFPreferencesAnyHost
    let activity = "Workspace.programActivityStatusPreferences"
    if let statuses = desired[activity] as? [String: Any] {
        desired[activity] = try JSONSerialization.data(withJSONObject: statuses, options: [.sortedKeys])
    }
    let key = "Workspace.customThemes"
    var existing: [Theme] = []
    if let value = CFPreferencesCopyValue(key as CFString, domain, user, host) {
        guard let data = value as? Data, let themes = try JSONSerialization.jsonObject(with: data) as? [Theme] else {
            throw InvalidPreferences("Unsupported Rex theme storage; preferences left unchanged")
        }
        existing = themes
    }

    let ids = Set(managed.compactMap { $0["id"] as? String })
    let merged = existing.filter { !ids.contains($0["id"] as? String ?? "") } + managed
    if !(merged as NSArray).isEqual(to: existing) {
        desired[key] = try JSONSerialization.data(withJSONObject: merged, options: [.sortedKeys])
    }
    let changes = desired.filter { key, value in
        guard let current = CFPreferencesCopyValue(key as CFString, domain, user, host) else { return true }
        return !(value as AnyObject).isEqual(current)
    }
    if changes.isEmpty { return }
    CFPreferencesSetMultiple(changes as CFDictionary, nil, domain, user, host)
    guard CFPreferencesSynchronize(domain, user, host) else {
        throw InvalidPreferences("Could not save Rex preferences")
    }
}

do {
    try apply(to: CommandLine.arguments[1] as CFString)
} catch {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    exit(1)
}
