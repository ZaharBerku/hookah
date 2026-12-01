// Turns a *.inline-css list of stylesheets into one minified CSS string module.
const fs = require("node:fs");
const path = require("node:path");
const postcss = require("postcss");
const cssnano = require("next/dist/compiled/cssnano-simple");

const appRoot = path.join(__dirname, "..");
const { plugins } = require(path.join(appRoot, "postcss.config.js"));

const resolveSource = (line, dir) =>
  line.startsWith(".")
    ? path.resolve(dir, line)
    : require.resolve(line, { paths: [appRoot] });

module.exports = function inlineCssLoader(list) {
  const done = this.async();
  const files = list
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => resolveSource(line, this.context));
  files.forEach((file) => this.addDependency(file));
  const css = files.map((file) => fs.readFileSync(file, "utf8")).join("\n");
  const pipeline = Object.entries(plugins).map(([name, options]) =>
    require(require.resolve(name, { paths: [appRoot] }))(options)
  );
  postcss([...pipeline, cssnano({}, postcss)])
    .process(css, { from: this.resourcePath })
    .then((result) => {
      for (const message of result.messages) {
        if (message.type === "dependency") this.addDependency(message.file);
        if (message.type === "dir-dependency") {
          this.addContextDependency(message.dir);
        }
      }
      done(null, `module.exports = ${JSON.stringify(result.css)};`);
    })
    .catch(done);
};
