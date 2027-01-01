import { fileURLToPath } from "node:url";
import { rspack } from "@rspack/core";

export default {
  mode: "production",
  entry: "./src/main.js",
  output: {
    path: fileURLToPath(new URL("dist/rspack", import.meta.url)),
    clean: true,
  },
  plugins: [new rspack.HtmlRspackPlugin({ title: "Consumer fixture" })],
};
