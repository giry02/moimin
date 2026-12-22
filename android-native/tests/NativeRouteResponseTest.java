package kr.moimin.android;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

public final class NativeRouteResponseTest {
    public static void main(String[] args) {
        expect("{\"code\":\"DAILY_ROUTE_LIMIT\"}", NativeRouteResponse.DAILY_LIMIT);
        expect("{\"code\":\"RATE_LIMITED\"}", NativeRouteResponse.TEMPORARY_LIMIT);
        expect("{\"code\":\"DAILY_BUSINESS_LIMIT\"}", NativeRouteResponse.TEMPORARY_LIMIT);
        expect("{\"error\":\"DAILY_ROUTE_LIMIT\"}", NativeRouteResponse.TEMPORARY_LIMIT);
        expect("<html>rate limit</html>", NativeRouteResponse.TEMPORARY_LIMIT);
        expect("{\"code\":\"DAILY_ROUTE_LIMIT\",\"detail\":\""+new String(new char[5000]).replace('\0','x')+"\"}",
                NativeRouteResponse.TEMPORARY_LIMIT);
        expect(null, NativeRouteResponse.TEMPORARY_LIMIT);
        if(!NativeRouteResponse.DAILY_LIMIT.contains("한국 시간 기준 자정")) throw new AssertionError("Daily reset missing");
        System.out.println("NativeRouteResponseTest passed (7 cases)");
    }

    private static void expect(String json, String wanted) {
        InputStream stream=json==null?null:new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8));
        String actual=NativeRouteResponse.limitMessage(stream);
        if(!wanted.equals(actual)) throw new AssertionError("Incorrect rate limit message: "+actual);
    }
}
