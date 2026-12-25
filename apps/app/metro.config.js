// Expo's defaults, with one change: Kriyan keeps its compiled files in its own folder.
//
// By default every Expo project on a machine shares $TMPDIR/metro-cache, and `--clear` in any of
// them (or in our own export:prod) empties it. The next `bun run dev` in every Kriyan worktree then
// compiles the whole app again. Worktrees still share this folder with each other.
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

// Exports get a second folder, so `expo export --clear` leaves the dev server's files alone.
const folder = process.env.NODE_ENV === "production" ? "kriyan-metro-export" : "kriyan-metro-dev";
// Expo doesn't export its store class, so take it from the store it made.
const FileStore = config.cacheStores[0].constructor;
config.cacheStores = [new FileStore({ root: join(tmpdir(), folder) })];

module.exports = config;
