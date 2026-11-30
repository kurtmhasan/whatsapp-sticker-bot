# 🎨 WhatsApp Çıkartma Botu

X (Twitter) linklerini, fotoğrafları, videoları ve GIF'leri **WhatsApp çıkartmasına** çeviren, istersen fotoğrafın **arka planını silip sadece kişiyi bırakan** küçük, kendi sunucunda çalışan bir bot.

> 🇬🇧 *A small self-hosted WhatsApp bot that turns X/Twitter links, photos, videos and GIFs into stickers — and with `!kes` removes the photo background (local AI, no external API). Runs in a resource-limited Docker container, only in groups you allow.*

---

## ✨ Özellikler

| | |
|---|---|
| 🐦 **X / Twitter linkleri** | Tweet'teki GIF, video ya da fotoğrafı indirip çıkartma yapar (önce fxtwitter, olmazsa yt-dlp) |
| 🖼️ **Fotoğraf & video** | Gruba atılan fotoğraf, video ve GIF'ler çıkartmaya dönüşür |
| ✂️ **`!kes` — arka plan silme** | Fotoğraftaki kişiyi keser, arka planı şeffaf yapar. Yapay zeka modeli **sunucunun içinde** çalışır, fotoğraf hiçbir siteye gönderilmez |
| 🔒 **Sadece izinli gruplar** | Bot yalnızca `.env`'de listelediğin gruplarda çalışır; özel sohbetlere ve diğer gruplara dokunmaz |
| 📐 **WhatsApp sınırlarına uyar** | 512×512, animasyonlu ≤ 500 KB, sabit ≤ 100 KB — gerekirse kaliteyi/süreyi otomatik düşürür |
| 🪶 **Hafif** | Boşta ~70–150 MB RAM. Docker'da 1 GB RAM / yarım çekirdek sınırıyla çalışır, port açmaz |
| 🇹🇷 **Türkçe** | Tüm bot mesajları Türkçe |

## 💬 Kullanım

| Gruba gönderdiğin | Sonuç |
|---|---|
| Bir tweet linki | Tweet'teki medya çıkartma olarak gelir |
| Fotoğraf / video / GIF | Çıkartma olarak gelir |
| Fotoğraf + açıklamaya **`!kes`** | Arka planı silinmiş çıkartma |
| Bir fotoğrafa **Yanıtla** → **`!kes`** | O fotoğraf kesilir |
| Fotoğraflı tweet linki + **`!kes`** | Tweet'teki fotoğraflar kesilir |
| Video / GIF + **`!kes`** | Kesme yapılmaz, bot uyarır (videoda model çalıştırılmaz) |
| **`!id`** *(sadece bot hesabının sahibi)* | Grubun kimliğini (JID) yazar — kurulumda lazım |

Bot işlerken mesaja ⏳, bitince ✅, hata olursa ❌ tepkisi bırakır.

## ⚙️ Nasıl çalışır?

```
Mesaj ──► izinli grup mu? ──► link / medya / !kes var mı?
                                   │
              ┌────────────────────┼─────────────────────┐
              ▼                    ▼                     ▼
        X linki indir        medyayı indir       !kes: rembg ile
     (fxtwitter / yt-dlp)                         arka planı sil
              └────────────────────┼─────────────────────┘
                                   ▼
                 ffmpeg ► 512×512 WebP + çıkartma bilgisi
                                   ▼
                           çıkartmayı gönder
```

- **WhatsApp bağlantısı:** [Baileys](https://github.com/WhiskeySockets/Baileys) — bot, WhatsApp'a "Bağlı cihaz" olarak bağlanır (WhatsApp Web gibi).
- **Arka plan silme:** [rembg](https://github.com/danielgatis/rembg) + `u2net_human_seg` modeli (insanı tutar, eşyaları siler). Her istekte ayrı bir süreç olarak çalışır ve iş bitince kapanır; model RAM'de sürekli durmaz.
- **İşler sırayla:** Aynı anda tek dönüştürme yapılır, tek çekirdekli sunucuları boğmaz. Önünde iş varsa bot "Sıradasın: 3." diye yazar, sıra gelince ⏳ tepkisi ⚙️ olur; bir kişi aynı anda en fazla 3 iş bekletebilir (`MAX_PENDING_PER_USER`).

## 🚀 Kurulum

### Seçenek A — Docker (sunucu için önerilen)

Gerekenler: Docker + Docker Compose. Port açmaya gerek yok.

```bash
git clone https://github.com/<kullanici-adin>/whatsapp-sticker-bot.git
cd whatsapp-sticker-bot
cp .env.example .env
mkdir -m 700 auth_info

docker compose up -d --build     # ilk hazırlık 5–10 dk (model imaja gömülür)
docker compose logs -f           # QR kodu burada çıkar
```

1. Telefonda **WhatsApp → ⋮ → Bağlı cihazlar → Cihaz bağla** ile QR'ı okut.
2. `WhatsApp'a bağlandı.` yazısını görünce `Ctrl+C` (bot arka planda çalışmaya devam eder).
3. Botun çalışacağı gruba **bot hesabının telefonundan** `!id` yaz, gelen JID'yi `.env` içindeki `ALLOWED_GROUP_JIDS` satırına ekle.
4. Ayarı uygulamak için: `docker compose up -d --force-recreate` *(`restart` yeni ayarı okumaz)*.

### Seçenek B — Kendi bilgisayarında

Gerekenler: Node.js ≥ 20, ffmpeg, yt-dlp; `!kes` için Python ≥ 3.11.

```bash
npm install
cp .env.example .env

# !kes için (isteğe bağlı)
python3 -m venv .venv
.venv/bin/pip install -r requirements-cutout.txt

npm start
```

QR ve `!id` adımları Docker ile aynı.

### İkinci numara (ör. arkadaşının hesabı)

Bot sadece bağlı olduğu numaranın bulunduğu grupları görür. Arkadaşın kendi gruplarında da kullanmak istiyorsa onun numarası da **aynı bota** bağlanır. Ayrı konteyner açılmaz, iki numaranın işleri aynı sırada tek tek yapılır. Yani sunucudaki yük (en fazla 1 GB / yarım çekirdek) numara eklenince artmaz.

1. `.env` dosyasına ekle (`ARKADAS_` öneki ismin büyük harfli hâli):
   ```bash
   EXTRA_ACCOUNTS=arkadas
   ARKADAS_PAIRING_PHONE=905551234567   # arkadaşının numarası
   ARKADAS_ALLOWED_GROUP_JIDS=
   ```
2. `docker compose up -d --force-recreate` ve `docker compose logs -f`. `[StickerBot:arkadas] Eşleştirme kodu: ...` satırı çıkar.
3. Arkadaşın o sırada telefonunun başında olsun (kod birkaç dakika geçerli). **WhatsApp → Bağlı cihazlar → Cihaz bağla → "Bunun yerine telefon numarasıyla bağla"** deyip kodu girsin.
4. Arkadaşın kendi grubuna **kendi telefonundan** `!id` yazsın, gelen JID'yi `ARKADAS_ALLOWED_GROUP_JIDS` satırına ekle ve tekrar `docker compose up -d --force-recreate`.

Oturumu `auth_info/arkadas/` içinde durur. Arkadaşın **Bağlı cihazlar → Çıkış yap** derse sadece onun numarası durur, seninki çalışmaya devam eder.

> 🔐 Arkadaşına söyle: bağlı cihaz olarak sunucun onun **tüm** WhatsApp mesajlarını teknik olarak alabilir ve `auth_info/arkadas/` onun hesabının anahtarıdır. İstediği an çıkış yapabilir. Hesap kısıtlama riski (aşağıdaki uyarı) onun numarası için de geçerli.

## 🔧 Ayarlar (`.env`)

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `ALLOWED_GROUP_JIDS` | — | Botun çalışacağı grupların JID'leri, virgülle ayrılır. **Boşsa bot hiçbir grupta çalışmaz** |
| `ALLOWED_USER_JIDS` | — | Özel sohbet izni (önerilmez, boş bırak) |
| `STICKER_PACK_NAME` / `STICKER_AUTHOR` | — | Çıkartmanın paket adı / yazarı |
| `MAX_VIDEO_SECONDS` | `8` | Animasyonlu çıkartmanın en uzun süresi |
| `MAX_INPUT_MB` | `30` | İşlenecek en büyük dosya |
| `MAX_PENDING_PER_USER` | `3` | Bir kişinin sırada bekletebileceği en fazla iş |
| `CUTOUT_ENABLED` | `true` | `!kes` özelliğini aç/kapat |
| `CUTOUT_MODEL` | `u2net_human_seg` | `isnet-general-use` eşyaları da tutar ama daha çok RAM ister |
| `PAIRING_PHONE` | — | QR yerine 8 haneli kodla bağlanmak için numara (ülke koduyla, `+` olmadan) |
| `EXTRA_ACCOUNTS` | — | Ek numaraların isimleri, virgülle (ör. `arkadas`). Her biri `ISIM_ALLOWED_GROUP_JIDS`, `ISIM_PAIRING_PHONE` gibi önekli ayarları kullanır |

## 📊 Kaynak kullanımı

Yarım çekirdek / 1 GB sınırlı konteynerde ölçüldü. Sınırlar tüm numaraların toplamıdır.

Sunucudaki diğer uygulamaları korumak için: işlemci sıkışınca onlar önceliklidir (`cpu_shares`), sunucunun belleği biterse çekirdek önce botu kapatır (`oom_score_adj`). Bot kendi sınırını aşarsa sadece bot yeniden başlar.


| Durum | RAM | Süre |
|---|---|---|
| Boşta | ~70–150 MB | — |
| Normal çıkartma | kısa süreli artış | 2–5 sn |
| `!kes` | en fazla ~540 MB | ~4 sn |

Docker imajı ~2.4 GB (Python + yapay zeka modeli dahil). İlk `!kes` gecikmesin diye model ve derleme önbelleği imaj hazırlanırken oluşturulur.

## 🔐 Güvenlik ve gizlilik

- **`auth_info/` = WhatsApp oturumun.** Bu klasöre sahip olan biri hesabına bağlı cihaz gibi bağlanabilir. Asla paylaşma, git'e ekleme (`.gitignore`'da). Sunucuda `chmod 700` ile koru.
- **Acil durum düğmesi:** Telefonda **Bağlı cihazlar → Çıkış yap** dediğin an oturum geçersiz olur.
- **Görseller saklanmaz.** Medya birkaç saniyeliğine geçici klasöre yazılır ve iş bitince silinir.
- **Diğer sohbetler işlenmez.** Bot izinli olmayan sohbetlerdeki mesajları okumadan yok sayar; mesaj içeriği loglanmaz.
- **Kendi numaranla mı, ayrı numarayla mı?** Bot bağlı olduğu hesabın tüm yeni mesajlarını *teknik olarak* alır. Sunucuya tam güvenmiyorsan botu ayrı bir numarayla (ör. WhatsApp Business + ikinci hat) kullan.

> ⚠️ **Uyarı:** Bu proje WhatsApp'ın resmi API'sini değil, gayriresmi bir istemciyi (Baileys) kullanır; bu WhatsApp kullanım koşullarına aykırıdır ve hesap kısıtlanabilir. Kişisel, düşük hacimli kullanım içindir: toplu mesaj atmaz, kendiliğinden kimseye yazmaz. Kullanım sorumluluğu sana aittir. İndirdiğin içeriklerin telif hakları sahiplerine aittir.

## 🧪 Testler

```bash
npm test
```

Çıkartma dönüştürme, `!kes` komut algılama, video reddi ve (rembg kuruluysa) gerçek arka plan silme testleri.

## 🙏 Teşekkür

Bu proje, [Daniel-Cossio/whatsapp-sticker-bot](https://github.com/Daniel-Cossio/whatsapp-sticker-bot) üzerine kuruldu. Üstüne eklenenler: `!kes` arka plan silme, Docker kurulumu ve kaynak sınırları, sadece-grup izni, dosya boyutu / zaman aşımı sınırları, iş kuyruğu, Türkçe mesajlar, kodla eşleştirme, Baileys 7 (LID) desteği.
