# 07 — Installing RealityTwin on an iPhone without a Mac

Apple only lets apps that are compiled with Xcode and signed by an Apple developer account
read the LiDAR scanner. Neither can happen inside this Linux workspace, so the build runs on
GitHub's macOS machines (`.github/workflows/ios.yml`) and the signed app reaches the phone
through **TestFlight**.

## What is automated

| Step | Who | Status |
|---|---|---|
| Swift core tests on macOS (`core` job) | GitHub Actions | written, needs a first run |
| Compile the full app for iPhone, unsigned (`build` job) → `RealityTwin-unsigned.ipa` artifact | GitHub Actions | written, needs a first run |
| Archive, cloud-sign and upload to TestFlight (`testflight` job) | GitHub Actions | runs only once the secrets below exist |
| Install from TestFlight on the phone | you | — |

The app has **not yet been compiled on macOS**. The first CI run is where any remaining compile
errors surface; fix them there before expecting a TestFlight build.

## One-time setup (owner of the Apple account)

1. **Apple Developer Program** membership (paid, yearly) — required for TestFlight.
2. **App Store Connect → Apps → +** : create an app with the bundle ID you will use
   (default `com.realitytwin.ai`; if it is taken, choose another and set it as the repository
   variable `BUNDLE_ID`). The bundle ID can be registered under *Certificates, Identifiers & Profiles*.
3. **App Store Connect → Users and Access → Integrations → App Store Connect API → +** :
   create a key with the **Admin** role (needed for cloud-managed signing). Download the `.p8`
   once and note the *Key ID* and *Issuer ID*.
4. **GitHub → repository → Settings → Secrets and variables → Actions**, add:

   | Secret | Value |
   |---|---|
   | `ASC_KEY_ID` | Key ID |
   | `ASC_ISSUER_ID` | Issuer ID |
   | `ASC_KEY_P8` | full text of the `.p8` file |
   | `APPLE_TEAM_ID` | Team ID (Membership details) |

   Never paste these into chat, issues or code.
5. Run **Actions → iOS → Run workflow**. When it finishes, the build appears in App Store Connect
   → TestFlight after Apple's processing (usually minutes). Answer the export-compliance question
   once (the app uses only standard OS cryptography: WebCrypto and CryptoKit).
6. On the iPhone: install **TestFlight** from the App Store, accept the invite (add yourself as an
   internal tester), install RealityTwin.

## Alternative without the paid program

Download the `RealityTwin-unsigned-ipa` artifact and sign/install it with a sideloading tool that
uses a free Apple ID from a Windows or Mac computer. Apps installed this way expire after 7 days.

---

# التثبيت على iPhone بدون جهاز Mac

1. **اشتراك Apple Developer** المدفوع (لازم لـ TestFlight).
2. في **App Store Connect** أنشئ تطبيقًا بمعرّف الحزمة `com.realitytwin.ai` (أو معرّف آخر وضعه في متغير المستودع `BUNDLE_ID`).
3. أنشئ **مفتاح API** بصلاحية Admin، ونزّل ملف `.p8`، واحفظ Key ID و Issuer ID.
4. في **GitHub ← Settings ← Secrets and variables ← Actions** أضف: `ASC_KEY_ID`، `ASC_ISSUER_ID`، `ASC_KEY_P8`، `APPLE_TEAM_ID`. لا تلصقها في المحادثة أبدًا.
5. شغّل **Actions ← iOS ← Run workflow**. يُبنى التطبيق على أجهزة Mac في السحابة ويُرفع إلى TestFlight.
6. على الهاتف: ثبّت تطبيق **TestFlight** ثم ثبّت RealityTwin منه.
