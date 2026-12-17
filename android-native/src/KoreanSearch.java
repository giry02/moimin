package kr.moimin.android;

import android.content.res.AssetManager;
import java.io.*;
import java.nio.*;
import java.text.Normalizer;
import java.util.*;
import java.util.regex.*;
import org.json.*;

/** WordPiece + mean pooling, using the same 64-dimensional Korean model as the web client. */
final class KoreanSearch {
    private final Map<String,Integer> vocab = new HashMap<>(42000);
    private final Set<Integer> special = new HashSet<>();
    private final FloatBuffer weights;
    private final Map<String,float[]> cache = new LinkedHashMap<String,float[]>(){
        protected boolean removeEldestEntry(Map.Entry<String,float[]> entry) { return size()>512; }
    };
    private static final Pattern PARTS=Pattern.compile("[\\p{IsHan}]|[\\p{L}\\p{N}&&[^\\p{IsHan}]]+|[^\\p{Z}\\p{C}\\s]");

    KoreanSearch(AssetManager assets) throws Exception {
        JSONObject config = new JSONObject(new String(read(assets.open("semantic-search/korean-tokenizer.json")), "UTF-8"));
        JSONObject words = config.getJSONObject("model").getJSONObject("vocab");
        Iterator<String> it=words.keys();
        while(it.hasNext()){String w=it.next();vocab.put(w,words.getInt(w));}
        JSONArray added=config.getJSONArray("added_tokens");
        for(int n=0;n<added.length();n++){
            JSONObject token=added.getJSONObject(n);
            if(token.optBoolean("special"))special.add(token.getInt("id"));
        }
        ByteBuffer raw = ByteBuffer.wrap(read(assets.open("semantic-search/kor-static-embedding-64.safetensors"))).order(ByteOrder.LITTLE_ENDIAN);
        long header=raw.getLong();
        if(header<1||header>4096||raw.remaining()-header!=32000*64*4||vocab.size()!=32000)throw new IOException("Model integrity");
        raw.position(8+(int)header);
        weights=raw.asFloatBuffer();
    }
    static byte[] read(InputStream stream) throws IOException {
        try(InputStream in=stream; ByteArrayOutputStream out=new ByteArrayOutputStream(Math.min(9000000,in.available()))){
            byte[] buf=new byte[16384];
            int n; while((n=in.read(buf))!=-1)out.write(buf,0,n);
            return out.toByteArray();
        }
    }
    synchronized float[] encode(String text) {
        float[] cached=cache.get(text);
        if(cached!=null)return cached;
        float[] v=new float[64];
        Matcher segments=PARTS.matcher(Normalizer.normalize(text,Normalizer.Form.NFC));
        int[] ids=new int[100];
        while(segments.find()){
            String word=segments.group();
            if(word.length()>100)continue;
            int n=0,i=0;
            while(i<word.length()){
                int end=word.length(); Integer index=null;
                while(end>i){
                    index=vocab.get((i==0?"":"##")+word.substring(i,end));
                    if(index!=null)break;
                    end--;
                }
                if(index==null){n=0;break;}
                ids[n++]=index; i=end;
            }
            for(int p=0;p<n;p++)if(!special.contains(ids[p]))for(int j=0;j<64;j++)v[j]+=weights.get(ids[p]*64+j);
        }
        float norm=(float)Math.sqrt(dot(v,v));
        if(norm>0)for(int i=0;i<64;i++)v[i]/=norm;
        cache.put(text,v);return v;
    }
    static float dot(float[]a,float[]b){float out=0;for(int i=0;i<a.length;i++)out+=a[i]*b[i];return out;}
}
