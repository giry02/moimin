package kr.moimin.android;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.*;

/** Accept both legacy combined labels and the newer region/district/neighborhood fields. */
final class NativeAreas {
    private NativeAreas(){}
    static String format(String... labels){
        LinkedHashSet<String> parts=new LinkedHashSet<>();
        for(String label:labels)if(label!=null)for(String word:label.trim().split("\\s+")){
            if(word.isEmpty()||word.equals("전체"))continue;
            String city=PlaceRecommendation.cityName(word);
            parts.add(city.isEmpty()?word:city);
        }
        return String.join(" ",parts);
    }
    static String group(JSONObject club){
        JSONObject d=club.optJSONObject("discovery");
        return format(club.optString("region"),d==null?"":d.optString("district"),d==null?"":d.optString("neighborhood"));
    }
    static boolean matches(JSONObject club,String selection){
        String area=group(club),filter=format(selection);
        return filter.isEmpty()||area.equals(filter)||area.startsWith(filter+" ");
    }
    static List<String> children(Collection<String> areas,String parent){
        Set<String> names=new LinkedHashSet<>();
        if(parent.isEmpty())names.addAll(PlaceRecommendation.cities());
        else names.addAll(PlaceRecommendation.districts(parent));
        String prefix=parent.isEmpty()?"":parent+" ";
        for(String area:areas)if(area.startsWith(prefix)&&area.length()>prefix.length())names.add(area.substring(prefix.length()).split(" ",2)[0]);
        return new ArrayList<>(names);
    }
    // Match the web app's consented BigDataCloud lookup. A response derived from IP is never used.
    static String parse(JSONObject data,float accuracy){
        String source=data.optString("lookupSource").replaceAll("[\\s_-]","").toLowerCase(Locale.ROOT);
        if(!"KR".equals(data.optString("countryCode"))||!("coordinates".equals(source)||"reversegeocoding".equals(source))
                ||!Float.isFinite(accuracy)||accuracy<0||accuracy>10000)return "";
        String city=PlaceRecommendation.cityName(data.optString("principalSubdivision"));
        if(city.isEmpty())city=PlaceRecommendation.cityName(data.optString("city"));
        if(city.isEmpty())return "";
        JSONObject info=data.optJSONObject("localityInfo");JSONArray admin=info==null?null:info.optJSONArray("administrative");
        ArrayList<String> labels=new ArrayList<>();
        if(admin!=null){
            if(admin.length()>40)return "";
            for(int i=0;i<admin.length();i++)if(admin.optJSONObject(i)!=null)labels.add(admin.optJSONObject(i).optString("name"));
        }
        labels.add(data.optString("city"));labels.add(data.optString("locality"));
        LinkedHashSet<String> districts=new LinkedHashSet<>();String town="";
        for(String label:labels)for(String word:label.trim().split("\\s+")){
            if(!PlaceRecommendation.cityName(word).isEmpty())continue;
            if(word.matches("[가-힣0-9·.]{1,30}[시군구]"))districts.add(word);
            if(word.matches("[가-힣0-9·.]{1,29}[동읍면]"))town=word;
        }
        if(accuracy>1000||(districts.isEmpty()&&!"세종".equals(city)))town="";
        String district=String.join(" ",districts);
        return district.length()>40?"":format(city,district,town);
    }
    static String lookup(double lat,double lng,float accuracy)throws Exception{
        if(!(lat>=32&&lat<=40&&lng>=123&&lng<=133&&accuracy>=0&&accuracy<=10000))return "";
        URL url=new URL("https://api.bigdatacloud.net/data/reverse-geocode-client?latitude="+lat+"&longitude="+lng+"&localityLanguage=ko");
        HttpURLConnection connection=(HttpURLConnection)url.openConnection();
        connection.setUseCaches(false);connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(6000);connection.setReadTimeout(7000);
        try{
            if(connection.getResponseCode()!=200)return "";
            try(InputStream input=connection.getInputStream();ByteArrayOutputStream response=new ByteArrayOutputStream()){
                byte[] buffer=new byte[4096];int n;
                while((n=input.read(buffer))!=-1){if(response.size()+n>65536)return "";response.write(buffer,0,n);}
                return parse(new JSONObject(response.toString("UTF-8")),accuracy);
            }
        }finally{connection.disconnect();}
    }
}
