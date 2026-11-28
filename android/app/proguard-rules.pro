# MatChat R8 rules. The stack keeps its own reflection surface small —
# kotlinx.serialization (generated serializers), okhttp (its bundled
# consumer rules cover it), and that is nearly all.

# kotlinx.serialization: the Moshi-style runtime lookups are gone —
# serializers are codegen — but the serializer() companions need keeping
# for the reified Json.decodeFromString paths.
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
-keepclassmembers @kotlinx.serialization.Serializable class ** {
    *** Companion;
    *** INSTANCE;
    kotlinx.serialization.KSerializer serializer(...);
}

# Tink ships compile-only references to error-prone/JSR-305 annotations —
# never present at runtime, safe to ignore.
-dontwarn com.google.errorprone.annotations.**
-dontwarn javax.annotation.**
-dontwarn java.lang.invoke.**

# okhttp3 is used via its consumer rules; okio's Optional/IntRange.
-dontwarn okhttp3.internal.platform.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**

# Compose: no reflection; keep the icon accessors actually used.
-keepclassmembers class androidx.compose.material.icons.** { *; }

# The web-app strings end up in a JSON blob read via FileProvider —
# keep the raw resources from being stripped from the APK.
-keepresourcexmlelements **
