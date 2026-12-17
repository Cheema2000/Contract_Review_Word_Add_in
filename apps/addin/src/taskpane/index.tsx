import * as React from "react";
import { createRoot } from "react-dom/client";
import App from "./components/App";
import { FluentProvider, webLightTheme } from "@fluentui/react-components";

/* global document, Office, module, require, HTMLElement */

const rootElement: HTMLElement | null = document.getElementById("container");
const root = rootElement ? createRoot(rootElement) : undefined;

const render = (Component: React.FC) =>
  root?.render(
    <FluentProvider theme={webLightTheme}>
      <Component />
    </FluentProvider>
  );

/*
 * Office.onReady fires once office.js has connected to Word. Calling the Word API
 * before this point fails, so the UI is rendered only after it.
 */
Office.onReady(() => render(App));

// Hot reload in development: re-render with the edited App without reloading the pane.
if ((module as any).hot) {
  (module as any).hot.accept("./components/App", () => {
    render(require("./components/App").default);
  });
}
