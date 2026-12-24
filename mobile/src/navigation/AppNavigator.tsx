import React, { useEffect, useState } from "react";
import { NavigationContainer, DarkTheme } from "@react-navigation/native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import * as Linking from "expo-linking";
import {
  CalendarClock,
  Download,
  Layers,
  LayoutDashboard,
  Menu,
} from "lucide-react-native";
import type { DownloadItem } from "@shared/types";
import { colors } from "@shared/theme/tokens";
import { useAuth } from "../context/AuthContext";
import { useDownloads } from "../context/DownloadsContext";
import { parseIncomingDeepLink } from "../security/deepLinkValidator";
import { ConnectScreen } from "../screens/ConnectScreen";
import { DashboardScreen } from "../screens/DashboardScreen";
import { DownloadsScreen } from "../screens/DownloadsScreen";
import { QueuesScreen } from "../screens/QueuesScreen";
import { SchedulerScreen } from "../screens/SchedulerScreen";
import { MoreScreen } from "../screens/MoreScreen";
import { HistoryScreen } from "../screens/HistoryScreen";
import { BrowserSyncScreen } from "../screens/BrowserSyncScreen";
import { SecuritySessionsScreen } from "../screens/SecuritySessionsScreen";
import { SettingsScreen } from "../screens/SettingsScreen";
import { AddDownloadSheet } from "../components/AddDownloadSheet";
import { VideoFormatSheet } from "../components/VideoFormatSheet";
import { RefreshUrlSheet } from "../components/RefreshUrlSheet";
import { ToastBanner } from "../components/ToastBanner";

type MoreStackParamList = {
  MoreHome: undefined;
  History: undefined;
  BrowserSync: undefined;
  SecuritySessions: undefined;
  Settings: undefined;
};

const Tab = createBottomTabNavigator();
const MoreStack = createNativeStackNavigator<MoreStackParamList>();

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: colors.bg,
    card: colors.surface,
    text: colors.textPrimary,
    border: colors.border,
    primary: colors.accent,
  },
};

const MoreNavigator: React.FC = () => (
  <MoreStack.Navigator
    screenOptions={{
      headerStyle: { backgroundColor: colors.surface },
      headerTintColor: colors.textPrimary,
      headerShadowVisible: false,
    }}
  >
    <MoreStack.Screen
      name="MoreHome"
      options={{ headerShown: false }}
    >
      {({ navigation }) => (
        <MoreScreen onNavigate={(route) => navigation.navigate(route)} />
      )}
    </MoreStack.Screen>
    <MoreStack.Screen
      name="History"
      component={HistoryScreen}
      options={{ title: "Download History" }}
    />
    <MoreStack.Screen
      name="BrowserSync"
      component={BrowserSyncScreen}
      options={{ title: "Browser Integration" }}
    />
    <MoreStack.Screen
      name="SecuritySessions"
      component={SecuritySessionsScreen}
      options={{ title: "Security & Sessions" }}
    />
    <MoreStack.Screen
      name="Settings"
      component={SettingsScreen}
      options={{ title: "Engine Settings" }}
    />
  </MoreStack.Navigator>
);

export const AppNavigator: React.FC = () => {
  const { isAuthenticated, loading } = useAuth();
  const { queues, settings, toasts, dismissToast, refreshAll } = useDownloads();

  const [addOpen, setAddOpen] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  const [modalInitialUrl, setModalInitialUrl] = useState("");
  const [refreshingItem, setRefreshingItem] = useState<DownloadItem | null>(null);

  // Handle incoming deep links (`hyperdownload://add?url=...`, `magnet:?xt=urn:btih:...`)
  // Always prompts user via confirmation sheet — never auto-downloads.
  useEffect(() => {
    if (!isAuthenticated) return;

    const handleUrl = (rawUrl: string | null) => {
      if (!rawUrl) return;
      const intent = parseIncomingDeepLink(rawUrl);
      if (!intent) return;
      setModalInitialUrl(intent.url);
      if (intent.type === "video") {
        setVideoOpen(true);
      } else {
        setAddOpen(true);
      }
    };

    Linking.getInitialURL().then(handleUrl).catch(() => {});
    const sub = Linking.addEventListener("url", (event) => handleUrl(event.url));
    return () => sub.remove();
  }, [isAuthenticated]);

  if (loading) {
    return null;
  }

  if (!isAuthenticated) {
    return <ConnectScreen />;
  }

  return (
    <>
      <NavigationContainer theme={navTheme}>
        <Tab.Navigator
          screenOptions={{
            headerShown: false,
            tabBarStyle: {
              backgroundColor: colors.surface,
              borderTopColor: colors.border,
              height: 62,
              paddingBottom: 8,
              paddingTop: 6,
            },
            tabBarActiveTintColor: colors.accent,
            tabBarInactiveTintColor: colors.textMuted,
            tabBarLabelStyle: {
              fontSize: 10,
              fontWeight: "600",
            },
          }}
        >
          <Tab.Screen
            name="Dashboard"
            options={{
              tabBarIcon: ({ color, size }) => (
                <LayoutDashboard color={color} size={size} />
              ),
            }}
          >
            {() => (
              <DashboardScreen
                onOpenAddUrl={() => {
                  setModalInitialUrl("");
                  setAddOpen(true);
                }}
                onOpenVideoExtract={() => {
                  setModalInitialUrl("");
                  setVideoOpen(true);
                }}
                onRefreshExpiredUrl={setRefreshingItem}
              />
            )}
          </Tab.Screen>

          <Tab.Screen
            name="Downloads"
            options={{
              tabBarIcon: ({ color, size }) => (
                <Download color={color} size={size} />
              ),
            }}
          >
            {() => (
              <DownloadsScreen
                onOpenAddUrl={() => {
                  setModalInitialUrl("");
                  setAddOpen(true);
                }}
                onOpenVideoExtract={() => {
                  setModalInitialUrl("");
                  setVideoOpen(true);
                }}
                onRefreshExpiredUrl={setRefreshingItem}
              />
            )}
          </Tab.Screen>

          <Tab.Screen
            name="Queues"
            component={QueuesScreen}
            options={{
              tabBarIcon: ({ color, size }) => (
                <Layers color={color} size={size} />
              ),
            }}
          />

          <Tab.Screen
            name="Scheduler"
            component={SchedulerScreen}
            options={{
              tabBarIcon: ({ color, size }) => (
                <CalendarClock color={color} size={size} />
              ),
            }}
          />

          <Tab.Screen
            name="More"
            component={MoreNavigator}
            options={{
              tabBarIcon: ({ color, size }) => <Menu color={color} size={size} />,
            }}
          />
        </Tab.Navigator>
      </NavigationContainer>

      <AddDownloadSheet
        visible={addOpen}
        onClose={() => setAddOpen(false)}
        queues={queues}
        defaultConnections={settings?.max_connections_per_download || 8}
        initialUrl={modalInitialUrl}
        onCreated={() => void refreshAll()}
        onSwitchToVideo={(videoUrl) => {
          setModalInitialUrl(videoUrl);
          setVideoOpen(true);
        }}
      />

      <VideoFormatSheet
        visible={videoOpen}
        onClose={() => setVideoOpen(false)}
        queues={queues}
        initialUrl={modalInitialUrl}
        onCreated={() => void refreshAll()}
      />

      <RefreshUrlSheet
        item={refreshingItem}
        onClose={() => setRefreshingItem(null)}
        onRefreshed={() => void refreshAll()}
      />

      <ToastBanner toasts={toasts} onDismiss={dismissToast} />
    </>
  );
};
