/* eslint-disable no-undef */

const devCerts = require("office-addin-dev-certs");
const CopyWebpackPlugin = require("copy-webpack-plugin");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const webpack = require("webpack");

const urlDev = "https://localhost:3000/";

/**
 * Production settings come from environment variables at build time:
 *   ADDIN_URL  where the built files are served, e.g. https://you.github.io/Contract_Review_Word_Add_in/
 *   API_URL    the deployed API's tRPC endpoint, e.g. https://contract-review-api.onrender.com/trpc
 * The manifest's localhost URLs are rewritten to ADDIN_URL; API_URL is baked into the bundle.
 */
function productionSettings() {
  const { ADDIN_URL, API_URL } = process.env;
  if (!ADDIN_URL || !API_URL) {
    throw new Error("Production build needs ADDIN_URL and API_URL. Example:\n" +
      "  ADDIN_URL=https://you.github.io/repo/ API_URL=https://api.example.com/trpc npm run build -w @contract-review/addin");
  }
  return { urlProd: ADDIN_URL.endsWith("/") ? ADDIN_URL : `${ADDIN_URL}/`, apiUrl: API_URL };
}

async function getHttpsOptions() {
  const httpsOptions = await devCerts.getHttpsServerOptions();
  return { ca: httpsOptions.ca, key: httpsOptions.key, cert: httpsOptions.cert };
}

module.exports = async (env, options) => {
  const dev = options.mode === "development";
  // Development: same-origin /trpc, forwarded by the dev server's proxy below.
  const { urlProd, apiUrl } = dev ? { urlProd: urlDev, apiUrl: "/trpc" } : productionSettings();
  const config = {
    devtool: "source-map",
    entry: {
      polyfill: ["core-js/stable", "regenerator-runtime/runtime"],
      react: ["react", "react-dom"],
      taskpane: {
        import: ["./src/taskpane/index.tsx", "./src/taskpane/taskpane.html"],
        dependOn: "react",
      },
      commands: "./src/commands/commands.ts",
    },
    output: {
      clean: true,
    },
    resolve: {
      extensions: [".ts", ".tsx", ".html", ".js"],
      // The shared package uses ESM-style imports ("./playbook.js") that point at .ts files.
      extensionAlias: { ".js": [".ts", ".js"] },
    },
    module: {
      rules: [
        {
          test: /\.ts$/,
          exclude: /node_modules/,
          use: {
            loader: "babel-loader",
          },
        },
        {
          test: /\.tsx?$/,
          exclude: /node_modules/,
          use: ["ts-loader"],
        },
        {
          test: /\.html$/,
          exclude: /node_modules/,
          use: "html-loader",
        },
        {
          test: /\.(png|jpg|jpeg|ttf|woff|woff2|gif|ico)$/,
          type: "asset/resource",
          generator: {
            filename: "assets/[name][ext][query]",
          },
        },
      ],
    },
    plugins: [
      new HtmlWebpackPlugin({
        filename: "taskpane.html",
        template: "./src/taskpane/taskpane.html",
        chunks: ["polyfill", "taskpane", "react"],
      }),
      new CopyWebpackPlugin({
        patterns: [
          {
            from: "assets/*",
            to: "assets/[name][ext][query]",
          },
          {
            from: "manifest*.xml",
            to: "[name]" + "[ext]",
            transform(content) {
              if (dev) {
                return content;
              } else {
                return content.toString().replace(new RegExp(urlDev, "g"), urlProd);
              }
            },
          },
        ],
      }),
      new HtmlWebpackPlugin({
        filename: "commands.html",
        template: "./src/commands/commands.html",
        chunks: ["polyfill", "commands"],
      }),
      new webpack.DefinePlugin({
        "process.env.API_URL": JSON.stringify(apiUrl),
      }),
      new webpack.ProvidePlugin({
        Promise: ["es6-promise", "Promise"],
      }),
    ],
    devServer: {
      hot: true,
      // The pane is served over HTTPS and a page on HTTPS may not call plain HTTP
      // ("mixed content"). Forwarding /trpc to the API keeps everything on one origin,
      // so we need neither a certificate on the API nor CORS.
      proxy: [{ context: ["/trpc"], target: "http://localhost:4000" }],
      headers: {
        "Access-Control-Allow-Origin": "*",
      },
      server: {
        type: "https",
        options: env.WEBPACK_BUILD || options.https !== undefined ? options.https : await getHttpsOptions(),
      },
      port: process.env.npm_package_config_dev_server_port || 3000,
    },
  };

  return config;
};
