import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/index.css";
import { App } from "./App";
import { ErrorBoundary } from "./components/common";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary variant="root" paneName="CrackGene">
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
