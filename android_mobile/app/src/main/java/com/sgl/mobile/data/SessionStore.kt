package com.sgl.mobile.data

import com.sgl.mobile.domain.AuthSession

interface SessionStore {
    fun load(): AuthSession?
    fun save(session: AuthSession, remember: Boolean)
    fun clear()
}

interface StringCipher {
    fun encrypt(plain: String): String
    fun decrypt(cipher: String): String
}
