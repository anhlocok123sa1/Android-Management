# Domain models
-keep class com.sgl.mobile.domain.** { *; }

# R8 Full Mode + firebase-components:16.1.0:
# ComponentDiscovery instantiates ML Kit ComponentRegistrars via reflection
# (getDeclaredConstructor().newInstance()). Keep no-arg constructors and members.
-keep class * implements com.google.firebase.components.ComponentRegistrar {
    public <init>();
    *;
}

# ML Kit Bundled Barcode Scanner (Dynamite local module, BarhopperV3 JNI & Protobuf)
-keep class com.google.mlkit.vision.barcode.bundled.internal.ThickBarcodeScannerCreator { *; }
-keep class com.google.android.gms.dynamite.descriptors.com.google.mlkit.dynamite.barcode.ModuleDescriptor { *; }
-keep class com.google.android.libraries.barhopper.** { *; }
-keep class com.google.photos.vision.barhopper.** { *; }
-keep class com.google.barhopper.deeplearning.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_barcode_bundled.** { *; }
