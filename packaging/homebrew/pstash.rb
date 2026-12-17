cask "pstash" do
  version "0.1.2"
  sha256 :no_check

  url "https://github.com/jameshyojaelee/pStash/releases/download/v#{version}/pStash_#{version}_universal.dmg"
  name "pStash"
  desc "Local-first, AI-native molecular biology, cloning & LIMS IDE"
  homepage "https://github.com/jameshyojaelee/pStash"

  depends_on macos: ">= :monterey"

  app "pStash.app"

  caveats <<~EOS
    Open-source pStash desktop builds are currently unsigned.
    If macOS Gatekeeper reports that pStash is damaged or cannot be opened, clear the quarantine flag once:
      xattr -cr /Applications/pStash.app
  EOS

  zap trash: [
    "~/Library/Application Support/org.pstash.app",
    "~/Library/Caches/org.pstash.app",
    "~/Library/Preferences/org.pstash.app.plist",
  ]
end
