package com.sgl.mobile.data

import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import com.sgl.mobile.domain.AuthSession
import com.sgl.mobile.domain.SglUser
import org.json.JSONArray
import org.json.JSONObject
import java.security.GeneralSecurityException
import java.security.InvalidKeyException
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encrypts and decrypts short strings using a 256-bit AES/GCM/NoPadding key stored in AndroidKeyStore.
 * Output format: `<Base64(iv)>:<Base64(ciphertext)>`.
 */
class AndroidKeystoreCipher(
    private val alias: String = "sgl_mobile_session_key"
) : StringCipher {

    private val lock = Any()

    override fun encrypt(plain: String): String = synchronized(lock) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        try {
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey(forceRecreate = false))
        } catch (e: GeneralSecurityException) {
            if (e is KeyPermanentlyInvalidatedException ||
                e is UnrecoverableKeyException ||
                e is InvalidKeyException
            ) {
                cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey(forceRecreate = true))
            } else {
                throw e
            }
        }
        val iv = cipher.iv
        check(iv != null && iv.isNotEmpty()) { "Missing AES-GCM initialization vector." }
        val encrypted = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        val encoder = Base64.getEncoder()
        return "${encoder.encodeToString(iv)}:${encoder.encodeToString(encrypted)}"
    }

    override fun decrypt(cipher: String): String = synchronized(lock) {
        val parts = cipher.split(PAYLOAD_SEPARATOR)
        require(parts.size == 2 && parts[0].isNotEmpty() && parts[1].isNotEmpty()) {
            "Invalid encrypted session format."
        }
        val decoder = Base64.getDecoder()
        val iv = decoder.decode(parts[0])
        val encrypted = decoder.decode(parts[1])
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val secretKey = (keyStore.getKey(alias, null) as? SecretKey)
            ?: throw IllegalStateException("Keystore alias '$alias' not found.")
        val jceCipher = Cipher.getInstance(TRANSFORMATION)
        jceCipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_BITS, iv))
        return String(jceCipher.doFinal(encrypted), Charsets.UTF_8)
    }

    private fun getOrCreateKey(forceRecreate: Boolean): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        if (!forceRecreate) {
            val existing = runCatching { keyStore.getKey(alias, null) as? SecretKey }.getOrNull()
            if (existing != null) return existing
        }
        if (keyStore.containsAlias(alias)) {
            keyStore.deleteEntry(alias)
        }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(AES_KEY_SIZE_BITS)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val AES_KEY_SIZE_BITS = 256
        const val GCM_TAG_BITS = 128
        const val PAYLOAD_SEPARATOR = ":"
    }
}

/**
 * Stores [AuthSession] metadata (token, expiry, user RBAC info; never password).
 * When `remember == true`, the JSON payload is encrypted via [cipher] into [prefs];
 * when `remember == false`, it lives only in process memory and clears [prefs].
 */
class EncryptedSessionStore(
    private val prefs: SharedPreferences,
    private val cipher: StringCipher
) : SessionStore {

    private val lock = Any()
    private var inMemorySession: AuthSession? = null

    override fun load(): AuthSession? = synchronized(lock) {
        inMemorySession?.let { return it }
        val storedCipher = prefs.getString(KEY_ENCRYPTED_SESSION, null) ?: return null
        if (storedCipher.isBlank()) {
            prefs.edit().remove(KEY_ENCRYPTED_SESSION).apply()
            return null
        }
        return try {
            val plainJson = cipher.decrypt(storedCipher)
            decodeSession(plainJson) ?: clearCorruptPrefsAndNull()
        } catch (_: Exception) {
            clearCorruptPrefsAndNull()
        }
    }

    override fun save(session: AuthSession, remember: Boolean) = synchronized(lock) {
        if (remember) {
            inMemorySession = null
            val encodedJson = encodeSession(session)
            val encrypted = cipher.encrypt(encodedJson)
            prefs.edit().putString(KEY_ENCRYPTED_SESSION, encrypted).apply()
        } else {
            inMemorySession = session
            prefs.edit().remove(KEY_ENCRYPTED_SESSION).apply()
        }
    }

    override fun clear() = synchronized(lock) {
        inMemorySession = null
        prefs.edit().remove(KEY_ENCRYPTED_SESSION).apply()
    }

    private fun clearCorruptPrefsAndNull(): AuthSession? {
        prefs.edit().remove(KEY_ENCRYPTED_SESSION).apply()
        return null
    }

    private fun encodeSession(session: AuthSession): String {
        val userObj = JSONObject()
            .put("id", session.user.id)
            .put("username", session.user.username)
            .put("full_name", session.user.fullName)
            .put("role", session.user.role)
            .put("permissions", JSONArray(session.user.permissions.toList()))
            .put("allowed_projects", JSONArray(session.user.allowedProjects))

        return JSONObject()
            .put("token", session.token)
            .put("expires_at", session.expiresAt)
            .put("user", userObj)
            .toString()
    }

    private fun decodeSession(rawJson: String): AuthSession? {
        val root = JSONObject(rawJson)
        val token = root.optCleanString("token").trim()
        val userObj = root.optJSONObject("user") ?: return null
        if (token.isEmpty()) return null
        val user = SglUser(
            id = userObj.optLong("id", 0L),
            username = userObj.optCleanString("username").trim(),
            fullName = userObj.optCleanString("full_name").trim(),
            role = userObj.optCleanString("role").trim(),
            permissions = userObj.optJSONArray("permissions").toCleanStringList().toSet(),
            allowedProjects = userObj.optJSONArray("allowed_projects").toCleanStringList()
        )
        return AuthSession(
            token = token,
            expiresAt = root.optCleanString("expires_at").trim(),
            user = user
        )
    }

    private companion object {
        const val KEY_ENCRYPTED_SESSION = "sgl_encrypted_session"
    }
}
