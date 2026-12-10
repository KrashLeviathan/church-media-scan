import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SharedReportPage } from "./components/SharedReportPage";
import { SHARE_PATH } from "./lib/share";
import "./styles.css";

const isShareView = window.location.pathname === SHARE_PATH;

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isShareView ? <SharedReportPage /> : <App />}</StrictMode>,
);
