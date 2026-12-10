"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import ReferenceNavigation from "./reference-ui/ReferenceNavigation";
import { usePresenceHeartbeat } from "../hooks/usePresenceHeartbeat";

export default function ReferenceAppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() || "/";
  const hideNavigation = pathname === "/" || pathname === "/welcome" || pathname === "/start" || pathname === "/login" || pathname === "/account";
  // Presence is only reported from signed-in app surfaces; the hook no-ops without a session.
  usePresenceHeartbeat(!hideNavigation);

  return (
    <>
      {!hideNavigation && <ReferenceNavigation />}
      <div className={!hideNavigation ? "allpha-reference-app-content" : undefined}>{children}</div>
    </>
  );
}
