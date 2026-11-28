import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { DetachedWorkspace, detachedPane } from "./workspace";

const detached = detachedPane();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {detached ? <DetachedWorkspace {...detached} /> : <App />}
  </StrictMode>,
);
