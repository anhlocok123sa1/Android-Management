package com.sgl.mobile.ui.login

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sgl.mobile.data.ApiResult
import com.sgl.mobile.data.SglRepository
import com.sgl.mobile.ui.navigation.NavEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class LoginUiState(
    val username: String = "",
    val password: String = "",
    val rememberMe: Boolean = true,
    val passwordVisible: Boolean = false,
    val isSubmitting: Boolean = false,
    val errorMessage: String? = null
)

class LoginViewModel(
    private val repository: SglRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(LoginUiState())
    val uiState: StateFlow<LoginUiState> = _uiState.asStateFlow()

    private val _events = Channel<NavEvent>(Channel.BUFFERED)
    val events: Flow<NavEvent> = _events.receiveAsFlow()

    fun onUsernameChange(v: String) {
        _uiState.update { it.copy(username = v, errorMessage = null) }
    }

    fun onPasswordChange(v: String) {
        _uiState.update { it.copy(password = v, errorMessage = null) }
    }

    fun onRememberMeChange(v: Boolean) {
        _uiState.update { it.copy(rememberMe = v) }
    }

    fun onTogglePasswordVisibility() {
        _uiState.update { it.copy(passwordVisible = !it.passwordVisible) }
    }

    fun submit() {
        val snapshot = _uiState.value
        if (snapshot.isSubmitting) return

        val trimmedUsername = snapshot.username.trim()
        val rawPassword = snapshot.password
        if (trimmedUsername.isEmpty() || rawPassword.isBlank()) {
            val validationMessage = when {
                trimmedUsername.isEmpty() && rawPassword.isBlank() ->
                    "Vui lòng nhập tên đăng nhập và mật khẩu."
                trimmedUsername.isEmpty() ->
                    "Vui lòng nhập tên đăng nhập."
                else ->
                    "Vui lòng nhập mật khẩu."
            }
            _uiState.update { it.copy(errorMessage = validationMessage) }
            return
        }

        _uiState.update { it.copy(isSubmitting = true, errorMessage = null) }

        viewModelScope.launch {
            try {
                when (val result = repository.login(trimmedUsername, rawPassword, snapshot.rememberMe)) {
                    is ApiResult.Success -> {
                        _uiState.update {
                            it.copy(
                                password = "",
                                isSubmitting = false,
                                errorMessage = null
                            )
                        }
                        _events.send(NavEvent.OpenDashboard)
                    }
                    is ApiResult.Unauthorized -> {
                        _uiState.update {
                            it.copy(
                                isSubmitting = false,
                                errorMessage = result.message.ifBlank { "Thông tin đăng nhập không hợp lệ." }
                            )
                        }
                    }
                    is ApiResult.Forbidden -> {
                        _uiState.update {
                            it.copy(
                                isSubmitting = false,
                                errorMessage = result.message.ifBlank {
                                    "Tài khoản không có quyền xem thiết bị (devices.view)."
                                }
                            )
                        }
                    }
                    is ApiResult.NetworkError -> {
                        _uiState.update {
                            it.copy(
                                isSubmitting = false,
                                errorMessage = result.message.ifBlank {
                                    "Không thể kết nối máy chủ. Vui lòng kiểm tra mạng."
                                }
                            )
                        }
                    }
                    is ApiResult.ApiError -> {
                        _uiState.update {
                            it.copy(
                                isSubmitting = false,
                                errorMessage = result.message.ifBlank {
                                    "Đăng nhập thất bại (${result.code})."
                                }
                            )
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isSubmitting = false,
                        errorMessage = e.message?.takeIf { msg -> msg.isNotBlank() }
                            ?: "Đã xảy ra lỗi không xác định khi đăng nhập."
                    )
                }
            }
        }
    }
}
