package com.sgl.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.sgl.mobile.ui.login.LoginScreen
import com.sgl.mobile.ui.login.LoginViewModel
import com.sgl.mobile.ui.navigation.NavEvent
import com.sgl.mobile.ui.navigation.SglMainShell
import com.sgl.mobile.ui.navigation.SglNavDestinations
import com.sgl.mobile.ui.theme.SglTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        val appContainer = (application as SglMobileApp).container

        setContent {
            var isDarkTheme by rememberSaveable {
                mutableStateOf(appContainer.themeStore.isDarkTheme())
            }
            val toggleTheme: () -> Unit = {
                val next = !isDarkTheme
                isDarkTheme = next
                appContainer.themeStore.setDarkTheme(next)
            }

            SglTheme(darkTheme = isDarkTheme) {
                SglMobileRoot(
                    appContainer = appContainer,
                    isDarkTheme = isDarkTheme,
                    onToggleTheme = toggleTheme
                )
            }
        }
    }
}

@Composable
private fun SglMobileRoot(
    appContainer: AppContainer,
    isDarkTheme: Boolean,
    onToggleTheme: () -> Unit
) {
    val rootNavController = rememberNavController()
    val startDestination = remember {
        if (appContainer.repository.currentSession.value != null) {
            SglNavDestinations.MAIN_SHELL
        } else {
            SglNavDestinations.LOGIN
        }
    }
    var sessionNotice by rememberSaveable { mutableStateOf<String?>(null) }

    NavHost(
        navController = rootNavController,
        startDestination = startDestination
    ) {
        composable(SglNavDestinations.LOGIN) {
            val loginViewModel: LoginViewModel = viewModel(
                factory = appContainer.viewModelFactory()
            )
            val uiState by loginViewModel.uiState.collectAsStateWithLifecycle()

            LaunchedEffect(loginViewModel) {
                withContext(Dispatchers.Main.immediate) {
                    loginViewModel.events.collect { event ->
                        if (event is NavEvent.OpenDashboard) {
                            sessionNotice = null
                            rootNavController.navigate(SglNavDestinations.MAIN_SHELL) {
                                popUpTo(SglNavDestinations.LOGIN) { inclusive = true }
                                launchSingleTop = true
                            }
                        }
                    }
                }
            }

            LoginScreen(
                uiState = uiState,
                isDarkTheme = isDarkTheme,
                onToggleTheme = onToggleTheme,
                sessionNotice = sessionNotice,
                onDismissSessionNotice = { sessionNotice = null },
                onUsernameChange = loginViewModel::onUsernameChange,
                onPasswordChange = loginViewModel::onPasswordChange,
                onRememberMeChange = loginViewModel::onRememberMeChange,
                onTogglePasswordVisibility = loginViewModel::onTogglePasswordVisibility,
                onSubmit = {
                    sessionNotice = null
                    loginViewModel.submit()
                }
            )
        }

        composable(SglNavDestinations.MAIN_SHELL) {
            SglMainShell(
                appContainer = appContainer,
                isDarkTheme = isDarkTheme,
                onToggleTheme = onToggleTheme,
                onReturnToLogin = { notice ->
                    sessionNotice = notice
                    rootNavController.navigate(SglNavDestinations.LOGIN) {
                        popUpTo(SglNavDestinations.MAIN_SHELL) { inclusive = true }
                        launchSingleTop = true
                    }
                }
            )
        }
    }
}
