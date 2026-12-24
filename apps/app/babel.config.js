// lucide-react-native's index pulls in every icon it has (about 1,900 modules, 2.2 MB of the web
// bundle), because Metro keeps a whole module once anything imports from it. This turns
// `import { Sun } from "lucide-react-native"` into an import of that one icon's file.
const { readFileSync } = require("node:fs");
const { dirname, join } = require("node:path");

// Its package.json isn't exported, so start from the file "require" finds: dist/cjs/<name>.js.
const index = join(dirname(require.resolve("lucide-react-native")), "../esm/lucide-react-native.mjs");
const files = new Map();
for (const [, names, file] of readFileSync(index, "utf8").matchAll(
  /export \{([^}]+)\} from '\.\/icons\/([^']+)\.mjs'/g,
))
  for (const [, name] of names.matchAll(/default as (\w+)/g)) files.set(name, file);
if (!files.size) throw new Error(`No icons found in ${index}: lucide-react-native changed its layout.`);

function lucidePerIcon({ types: t }) {
  return {
    name: "lucide-per-icon",
    visitor: {
      ImportDeclaration(path) {
        if (path.node.source.value !== "lucide-react-native" || path.node.importKind === "type") return;
        const out = [];
        for (const spec of path.node.specifiers) {
          if (spec.importKind === "type") continue;
          const file = files.get(spec.imported?.name);
          // Types arrive here unmarked too; an unknown name stays on the index.
          if (!file) return;
          out.push(
            t.importDeclaration(
              [t.importDefaultSpecifier(t.identifier(spec.local.name))],
              t.stringLiteral(`lucide-react-native/icons/${file}`),
            ),
          );
        }
        path.replaceWithMultiple(out);
      },
    },
  };
}

module.exports = (api) => {
  api.cache(true);
  return { presets: ["babel-preset-expo"], plugins: [lucidePerIcon] };
};
