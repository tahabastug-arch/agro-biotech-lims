import React, { useEffect, useState } from 'react';
import {
  fetchCurrentSession,
  fetchHealth,
  fetchSetupStatus,
  login,
  logout,
  switchLab,
} from './api/client.js';
import { DashboardView } from './components/DashboardView.js';
import { FirstRunSetupWizard } from './components/FirstRunSetupWizard.js';
import { LoginView } from './components/LoginView.js';
import { useTheme } from './hooks/useTheme.js';
import type { AuthSessionPayload, HealthResponse, SetupStatusResponse } from './types/api.js';

export const App: React.FC = () => {
  useTheme();
  const [session, setSession] = useState<AuthSessionPayload | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [setupStatus, setSetupStatus] = useState<SetupStatusResponse | null>(null);
  const [initializing, setInitializing] = useState(true);

  useEffect(() => {
    let mounted = true;

    async function bootstrap() {
      try {
        const [healthRes, setupRes, sessionRes] = await Promise.allSettled([
          fetchHealth(),
          fetchSetupStatus(),
          fetchCurrentSession(),
        ]);

        if (!mounted) return;

        if (healthRes.status === 'fulfilled') {
          setHealth(healthRes.value);
        }
        if (setupRes.status === 'fulfilled') {
          setSetupStatus(setupRes.value);
        }
        if (sessionRes.status === 'fulfilled') {
          setSession(sessionRes.value);
        }
      } finally {
        if (mounted) {
          setInitializing(false);
        }
      }
    }

    void bootstrap();
    return () => {
      mounted = false;
    };
  }, []);

  const handleLogin = async (email: string, password: string) => {
    const authPayload = await login(email, password);
    setSession(authPayload);
  };

  const handleSwitchLab = async (labId: string) => {
    const updatedPayload = await switchLab(labId);
    setSession(updatedPayload);
  };

  const handleLogout = async () => {
    await logout();
    setSession(null);
  };

  if (initializing) {
    return (
      <div className="loading-screen">
        Oturum ve sistem durumu doğrulanıyor...
      </div>
    );
  }

  if (!session && setupStatus?.setupRequired) {
    return (
      <FirstRunSetupWizard
        initialStatus={setupStatus}
        onComplete={(authPayload) => {
          setSetupStatus((prev) => (prev ? { ...prev, setupRequired: false } : null));
          setSession(authPayload);
        }}
      />
    );
  }

  if (!session) {
    return (
      <LoginView
        health={health}
        desktopLocalMode={Boolean(setupStatus?.desktopLocalMode)}
        onLogin={handleLogin}
      />
    );
  }

  return (
    <DashboardView
      session={session}
      onSwitchLab={handleSwitchLab}
      onLogout={handleLogout}
    />
  );
};
