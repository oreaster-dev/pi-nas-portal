import { Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { Spinner } from "./components/ui";
import { useAuth } from "./store/auth";

import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import FilesPage from "./pages/Files";
import Photos from "./pages/Photos";
import Favorites from "./pages/Favorites";
import Recent from "./pages/Recent";
import SharedFolders from "./pages/SharedFolders";
import Disks from "./pages/Disks";
import StorageAnalyzer from "./pages/StorageAnalyzer";
import LargestFiles from "./pages/LargestFiles";
import LargestFolders from "./pages/LargestFolders";
import SambaShares from "./pages/SambaShares";
import UsersGroups from "./pages/UsersGroups";
import Permissions from "./pages/Permissions";
import SambaConfig from "./pages/SambaConfig";
import Connections from "./pages/Connections";
import SystemLogs from "./pages/SystemLogs";
import TerminalPage from "./pages/Terminal";
import {
  SettingsAbout, SettingsAppearance, SettingsApplication, SettingsScanning,
  SettingsSecurity,
} from "./pages/Settings";

function FullPageSpinner() {
  return (
    <div className="flex h-full items-center justify-center">
      <Spinner size={30} />
    </div>
  );
}

export default function App() {
  const { user, loading } = useAuth();
  if (loading) return <FullPageSpinner />;
  if (!user) return <Login />;
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/files" element={<FilesPage />} />
        <Route path="/photos" element={<Photos />} />
        <Route path="/favorites" element={<Favorites />} />
        <Route path="/recent" element={<Recent />} />
        <Route path="/shared" element={<SharedFolders />} />
        <Route path="/storage/disks" element={<Disks />} />
        <Route path="/storage/analyzer" element={<StorageAnalyzer />} />
        <Route path="/storage/largest-files" element={<LargestFiles />} />
        <Route path="/storage/largest-folders" element={<LargestFolders />} />
        <Route path="/admin/shares" element={<SambaShares />} />
        <Route path="/admin/users" element={<UsersGroups />} />
        <Route path="/admin/permissions" element={<Permissions />} />
        <Route path="/admin/samba-config" element={<SambaConfig />} />
        <Route path="/admin/connections" element={<Connections />} />
        <Route path="/admin/system" element={<SystemLogs />} />
        <Route path="/admin/terminal" element={<TerminalPage />} />
        <Route path="/settings/appearance" element={<SettingsAppearance />} />
        <Route path="/settings/application" element={<SettingsApplication />} />
        <Route path="/settings/security" element={<SettingsSecurity />} />
        <Route path="/settings/scanning" element={<SettingsScanning />} />
        <Route path="/settings/about" element={<SettingsAbout />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
