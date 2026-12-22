import { useCurrentTheme } from "@dynatrace/strato-components/core";
import { SegmentsProvider } from "@dynatrace/strato-components/filters";
import { PageLayout } from "@dynatrace/strato-components/layouts";
import React, { useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Header } from "./components/Header";
import { usePageSettings } from "./hooks/usePageSettings";
import { SegmentQueryScope } from "./components/SegmentQueryScope";
import { TagFilterProvider } from "./components/SharedFilters";
import { Automation } from "./pages/Automation";
import { BlastRadius } from "./pages/BlastRadius";
import { Home } from "./pages/Home";
import { Security } from "./pages/Security";
import { flowSearch } from "./components/ServiceFlowView";
import { Starfield } from "./pages/Starfield";

/** The service flow was its own tab; it is now a view of the Topology page. Old links keep their start. */
const ServiceFlowRedirect = () => {
  const params = new URLSearchParams(useLocation().search);
  const app = params.get("app");
  const service = params.get("service");
  return <Navigate to={`/topology${flowSearch(app ? { app } : service ? { service } : null)}`} replace />;
};

export const App = () => {
  const { showStarfield, isLoading } = usePageSettings();
  // The page's own colours (dashboard.css) follow the user's Appearance setting, as Strato's controls do.
  const theme = useCurrentTheme();
  useEffect(() => { document.documentElement.dataset.opsTheme = theme; }, [theme]);
  return (
    <PageLayout>
      <PageLayout.Header>
        <Header />
      </PageLayout.Header>
      <PageLayout.Content>
        {/* Segments and tags are chosen once and hold on every page. Queries that must not be
            narrowed - entity lists, Blast radius's dependency graph - opt out with filterSegments: []. */}
        <SegmentsProvider>
          <SegmentQueryScope>
            <TagFilterProvider>
              <Routes>
                {/* Blast radius is the landing page: problem, impact and analysis in one place. "/" used
                    to be the topology map; old links to it now land here. */}
                <Route path="/" element={<Navigate to="/blast-radius" replace />} />
                <Route path="/automation" element={<Automation />} />
                <Route path="/blast-radius" element={<BlastRadius />} />
                <Route path="/topology" element={<Home />} />
                <Route path="/security" element={<Security />} />
                <Route path="/service-flow" element={<ServiceFlowRedirect />} />
                {/* Switched off in the app settings: a bookmarked link lands on the first page instead. */}
                <Route path="/starfield" element={showStarfield ? (isLoading ? null : <Starfield />) : <Navigate to="/blast-radius" replace />} />
              </Routes>
            </TagFilterProvider>
          </SegmentQueryScope>
        </SegmentsProvider>
      </PageLayout.Content>
    </PageLayout>
  );
};
