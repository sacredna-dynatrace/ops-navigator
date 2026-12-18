import React from "react";
import { Link } from "react-router-dom";
import { AppHeader } from "@dynatrace/strato-components/layouts";
import { getAppVersion } from "@dynatrace-sdk/app-environment";
import { usePageSettings } from "../hooks/usePageSettings";

const appVersion = getAppVersion();
const APP_VERSION = appVersion.startsWith("dt.missing") ? "dev" : appVersion;

export const Header = () => {
  // Starfield can be switched off per environment in the app settings; it stays out of the header
  // until the settings came back, so a hidden page does not flash in.
  const { showStarfield, isLoading } = usePageSettings();
  return (
    <AppHeader>
      <AppHeader.Navigation>
        <AppHeader.Logo as={Link} to="/blast-radius" />
        <AppHeader.NavigationItem as={Link} to="/blast-radius">
          Blast radius
        </AppHeader.NavigationItem>
        <AppHeader.NavigationItem as={Link} to="/topology">
          Topology
        </AppHeader.NavigationItem>
        {showStarfield && !isLoading && (
          <AppHeader.NavigationItem as={Link} to="/starfield">
            Starfield
          </AppHeader.NavigationItem>
        )}
        <AppHeader.NavigationItem as={Link} to="/security">
          Security
        </AppHeader.NavigationItem>
        <AppHeader.NavigationItem as={Link} to="/automation">
          Automation
        </AppHeader.NavigationItem>
      </AppHeader.Navigation>
      <AppHeader.ActionItems>
        <span className="version-badge">v{APP_VERSION}</span>
      </AppHeader.ActionItems>
    </AppHeader>
  );
};
