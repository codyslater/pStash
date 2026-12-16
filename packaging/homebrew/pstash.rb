cask "pstash" do
  arch arm: "aarch64", intel: "x64"

  version "0.1.0"
  sha256 :no_check

  url "https://github.com/jameshyojaelee/pStash/releases/download/v#{version}/pStash_#{version}_#{arch}.dmg"
  name "pStash"
  desc "Local-first, AI-native molecular biology, cloning & LIMS IDE"
  homepage "https://github.com/jameshyojaelee/pStash"

  depends_on macos: ">= :monterey"

  app "pStash.app"

  zap trash: [
    "~/Library/Application Support/org.pstash.app",
    "~/Library/Caches/org.pstash.app",
    "~/Library/Preferences/org.pstash.app.plist",
  ]
end
