package kr.moimin.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import org.json.JSONObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Keeps only an authenticated ciphertext in the application's private preferences. */
final class NativeSessionStore {
    private static final String PREFS = "account-session";
    private static final String ALIAS = "moimin-account-session-v1";
    private static final String RECORD = "sealed";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final int IV_LENGTH = 12;

    static final class Credential {
        final String id;
        final String token;

        Credential(String id, String token) {
            this.id = id;
            this.token = token;
        }
    }

    private NativeSessionStore() {}

    private static SharedPreferences prefs(Context app) {
        return app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static KeyStore keystore() throws Exception {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        return store;
    }

    private static SecretKey key(boolean create) throws Exception {
        SecretKey existing = (SecretKey) keystore().getKey(ALIAS, null);
        if (existing != null || !create) return existing;

        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }

    private static byte[] associatedData(String origin) {
        return (ALIAS + "\n" + origin).getBytes(StandardCharsets.UTF_8);
    }

    static boolean hasCredential(Context app) {
        return prefs(app).contains(RECORD);
    }

    static void save(Context app, String origin, String id, String token) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        cipher.updateAAD(associatedData(origin));
        byte[] iv = cipher.getIV();
        if (iv.length != IV_LENGTH) throw new IOException("Invalid session nonce");
        byte[] plaintext = new JSONObject().put("id", id).put("token", token).toString().getBytes(StandardCharsets.UTF_8);
        byte[] encrypted = cipher.doFinal(plaintext);
        byte[] record = new byte[IV_LENGTH + encrypted.length];
        System.arraycopy(iv, 0, record, 0, IV_LENGTH);
        System.arraycopy(encrypted, 0, record, IV_LENGTH, encrypted.length);
        if (!prefs(app).edit().putString(RECORD, Base64.encodeToString(record, Base64.NO_WRAP)).commit())
            throw new IOException("Cannot store session");
    }

    static Credential read(Context app, String origin) throws Exception {
        String encoded = prefs(app).getString(RECORD, null);
        if (encoded == null) return null;
        if (encoded.length() > 512) throw new IOException("Invalid session record");
        byte[] data = Base64.decode(encoded, Base64.NO_WRAP);
        SecretKey secret = key(false);
        if (secret == null || data.length <= IV_LENGTH + 16) throw new IOException("Invalid session record");

        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secret, new GCMParameterSpec(128, data, 0, IV_LENGTH));
        cipher.updateAAD(associatedData(origin));
        JSONObject opened = new JSONObject(new String(cipher.doFinal(data, IV_LENGTH, data.length - IV_LENGTH), StandardCharsets.UTF_8));
        return new Credential(opened.getString("id"), opened.getString("token"));
    }

    static void clear(Context app) {
        prefs(app).edit().remove(RECORD).commit();
        // Removing the key also makes an old ciphertext unusable after a failed preferences write.
        try { keystore().deleteEntry(ALIAS); }
        catch (Exception unavailable) { /* An inaccessible key cannot restore the session. */ }
    }
}
