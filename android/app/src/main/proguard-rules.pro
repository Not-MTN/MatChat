# Kotlinx serialization: generated serializers are looked up reflectively-ish.
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
-keepclassmembers class com.matchat.app.data.model.** {
    *** Companion;
}
-keepclasseswithmembers class com.matchat.app.data.model.** {
    kotlinx.serialization.KSerializer serializer(...);
}
# OkHttp/Okio platform notes only.
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
