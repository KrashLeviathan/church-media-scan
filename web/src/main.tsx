import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AboutPage } from "./components/AboutPage";
import { PromptPage } from "./components/PromptPage";
import { SharedReportPage } from "./components/SharedReportPage";
import { guideIdFromPath } from "./lib/saved";
import { SHARE_PATH } from "./lib/share";
import "./styles.css";

// Only admins use it, so it isn't part of the main bundle.
const AdminPage = lazy(() => import("./components/AdminPage").then((m) => ({ default: m.AdminPage })));
const HistoryPage = lazy(() => import("./components/HistoryPage").then((m) => ({ default: m.HistoryPage })));

const path = window.location.pathname.replace(/\/+$/, "") || "/";
// /prompt is deliberately unlinked: a page for whoever runs the site to tune the review prompt.
const guideId = guideIdFromPath(path);
const page =
  path === SHARE_PATH ? (
    <SharedReportPage />
  ) : guideId ? (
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

createRoot(document.getElementById("root")!).render(<StrictMode>{page}</StrictMode>);
