package com.sgl.mobile.data

import com.sgl.mobile.domain.AuthSession
import com.sgl.mobile.domain.Device

sealed interface ApiResult<out T> {
    data class Success<T>(val data: T) : ApiResult<T>
    data class Unauthorized(val message: String) : ApiResult<Nothing>
    data class Forbidden(val message: String) : ApiResult<Nothing>
    data class NetworkError(val message: String) : ApiResult<Nothing>
    data class ApiError(val code: String, val message: String) : ApiResult<Nothing>
}

data class LoginResponse(
    val session: AuthSession
)

data class DevicesSnapshot(
    val serverTime: String,
    val devices: List<Device>
)

data class DeltaUpdatesResponse(
    val serverTime: String,
    val nextCursor: String,
    val devices: List<Device>
)

data class AssignProjectResponse(
    val updatedCount: Int,
    val project: String,
    val software: String,
    val notes: String,
    val clearNotes: Boolean
)
