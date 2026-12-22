package kr.moimin.android;

import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/** Bounds route responses and distinguishes the daily account quota from a temporary limit. */
final class NativeRouteResponse {
    static final String DAILY_LIMIT = "오늘 길찾기 이용 한도에 도달했어요. 한국 시간 기준 자정 이후 다시 이용할 수 있어요.";
    static final String TEMPORARY_LIMIT = "길찾기 요청이 많아요. 잠시 후 다시 시도해 주세요.";

    static JSONObject read(InputStream stream, int limit) throws IOException, JSONException {
        try (InputStream in = stream; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] block = new byte[8192];
            int count;
            while ((count = in.read(block)) != -1) {
                if (bytes.size() + count > limit) throw new IOException("Response too large");
                bytes.write(block, 0, count);
            }
            return new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
        }
    }

    static String limitMessage(InputStream error) {
        if (error != null) {
            try {
                if ("DAILY_ROUTE_LIMIT".equals(read(error, 4096).optString("code"))) return DAILY_LIMIT;
            } catch (IOException | JSONException ignored) { }
        }
        return TEMPORARY_LIMIT;
    }
}
