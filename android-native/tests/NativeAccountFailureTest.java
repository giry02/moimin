package kr.moimin.android;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Runs on the JVM using platform-compatible org.json; does not make network requests. */
public final class NativeAccountFailureTest {
    private static final String DAILY_AI = "{\"code\":\"DAILY_AI_LIMIT\"}";

    public static void main(String[] args) throws Exception {
        expect(429, DAILY_AI, "DAILY_AI_LIMIT", true);
        expect(429, "{\"code\":\"RATE_LIMITED\"}", "RATE_LIMITED", false);
        expect(429, "{\"code\":\"DAILY_ROUTE_LIMIT\"}", "DAILY_ROUTE_LIMIT", false);
        expect(429, "{\"error\":\"DAILY_AI_LIMIT\"}", "", false);
        expect(429, "<html>rate limit</html>", "", false);
        expect(429, "{\"code\":\"DAILY_AI_LIMIT\",\"detail\":\""+new String(new char[5000]).replace('\0','x')+"\"}", "", false);
        expect(429, null, "", false);
        expect(401, DAILY_AI, "", false);
        expect(503, DAILY_AI, "", false);
        System.out.println("NativeAccountFailureTest passed (9 cases)");
    }

    private static void expect(int status, String json, String code, boolean daily) throws Exception {
        Response response = new Response(status, json);
        Method read = NativeAccount.class.getDeclaredMethod("responseText", HttpURLConnection.class, int.class);
        read.setAccessible(true);
        try {
            read.invoke(null, response, 1024);
            throw new AssertionError("HTTP error must throw Failure");
        } catch (InvocationTargetException ex) {
            if (!(ex.getCause() instanceof NativeAccount.Failure)) throw ex;
            NativeAccount.Failure failure = (NativeAccount.Failure)ex.getCause();
            if (failure.status != status || !code.equals(failure.code) || daily != failure.isDailyAiLimit()) {
                throw new AssertionError("Incorrect failure for status " + status);
            }
            if (response.errorReads != (status == 429 ? 1 : 0)) throw new AssertionError("Unexpected error stream read");
        }
    }

    private static final class Response extends HttpURLConnection {
        final int status;
        final InputStream error;
        int errorReads;

        Response(int status, String json) throws Exception {
            super(new URL("http://localhost"));
            this.status = status;
            this.error = json == null ? null : new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8));
        }

        @Override public int getResponseCode() { return status; }
        @Override public InputStream getErrorStream() { errorReads++; return error; }
        @Override public void connect() { throw new AssertionError("Unexpected network request"); }
        @Override public void disconnect() { }
        @Override public boolean usingProxy() { return false; }
    }
}
