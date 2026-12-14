import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AboutPage } from "./components/AboutPage";
import { PromptPage } from "./components/PromptPage";
import { SharedReportPage } from "./components/SharedReportPage";
import { pageView } from "./lib/analytics";
import { readNavEntry } from "./lib/flow";
import { guideIdFromPath } from "./lib/saved";
import { SHARE_PATH } from "./lib/share";
import "./styles.css";

// Only admins use it, so it isn't part of the main bundle.
const AdminPage = lazy(() => import("./components/AdminPage").then((m) => ({ default: m.AdminPage })));
const HistoryPage = lazy(() => import("./components/HistoryPage").then((m) => ({ default: m.HistoryPage })));

const path = window.location.pathname.replace(/\/+$/, "") || "/";
// /prompt is deliberately unlinked: a page for whoever runs the site to tune the review prompt.
const guideId = guideIdFromPath(path);
// A guide made in the scan flow takes its share link as its address: a reload or a Back to it brings
// back the flow's page (with its history entry), not the page for opening a link.
const flowPage = readNavEntry(window.history.state)?.page;
const inFlow = flowPage?.name === "report" && flowPage.save.status === "saved" && flowPage.save.ref.id === guideId;
const page =
  path === SHARE_PATH ? (
    <SharedReportPage />
  ) : guideId && !inFlow ? (
    <SharedReportPage id={guideId} />
  ) : path === "/history" ? (
    <Suspense fallback={null}>
      <HistoryPage />
    </Suspense>
  ) : path === "/about" ? (
    <AboutPage />
  ) : path === "/prompt" ? (
    <PromptPage />
  ) : path === "/admin" ? (
    <Suspense fallback={null}>
      <AdminPage />
    </Suspense>
  ) : (
    <App />
  );

// Analytics, when it's on (lib/analytics.ts). The scan flow names its own pages as they change.
const pageName =
  path === SHARE_PATH || (guideId && !inFlow) ? "Shared guide" : { "/history": "History", "/about": "About", "/prompt": "Prompt", "/admin": "Admin" }[path];
if (pageName) pageView(pageName);

createRoot(document.getElementById("root")!).render(<StrictMode>{page}</StrictMode>);
