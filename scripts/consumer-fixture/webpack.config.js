import { fileURLToPath } from "node:url";
import HtmlWebpackPlugin from "html-webpack-plugin";

export default {
  mode: "production",
  entry: "./src/main.js",
  output: {
    path: fileURLToPath(new URL("dist/webpack", import.meta.url)),
    clean: true,
  },
  plugins: [new HtmlWebpackPlugin({ title: "Consumer fixture" })],
};
