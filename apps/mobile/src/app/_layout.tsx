import { Stack } from "expo-router"
import { StatusBar } from "expo-status-bar"
import { GestureHandlerRootView } from "react-native-gesture-handler"
import { MobileThemeProvider, useMobileTheme } from "../ui"
import { MobileLanguageProvider } from "../language"
import { ConnectionProvider, ConnectedWorkspace, useConnection } from "../connection-context"

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <MobileLanguageProvider>
        <MobileThemeProvider>
          <ConnectionProvider>
            <Navigation />
          </ConnectionProvider>
        </MobileThemeProvider>
      </MobileLanguageProvider>
    </GestureHandlerRootView>
  )
}

function Navigation() {
  const { state } = useConnection()
  return (
    <ConnectedWorkspace connection={state.connection}>
      <AppStack />
    </ConnectedWorkspace>
  )
}

function AppStack() {
  const theme = useMobileTheme()
  return (
    <>
      <StatusBar style={theme.dark ? "light" : "dark"} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.paper },
          headerStyle: { backgroundColor: theme.paper },
          headerTintColor: theme.accent,
          headerTitleStyle: { color: theme.text },
          headerShadowVisible: false,
          animation: theme.reduceMotion ? "none" : "default",
        }}
      />
    </>
  )
}
