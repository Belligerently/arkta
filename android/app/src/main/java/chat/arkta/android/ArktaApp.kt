// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.app.Application
import android.graphics.Typeface
import com.facebook.drawee.backends.pipeline.Fresco
import com.facebook.imagepipeline.core.ImagePipelineConfig
import com.facebook.imagepipeline.memory.PoolConfig
import com.facebook.imagepipeline.memory.PoolFactory
import com.lynx.service.image.LynxImageService
import com.lynx.service.log.LynxLogService
import com.lynx.tasm.LynxEnv
import com.lynx.tasm.behavior.Behavior
import com.lynx.tasm.behavior.shadow.text.TypefaceCache
import com.lynx.tasm.service.LynxServiceCenter
import com.lynx.xelement.XElementBehaviors

class ArktaApp : Application() {
    companion object {
        lateinit var host: ArktaHost
            private set

        /** The only XElement behaviours the UI uses; the rest are not even on the classpath. */
        private val XELEMENT_NAMES = setOf("input", "textarea", "svg", "x-svg")

        fun xelementBehaviors(): List<Behavior> =
            XElementBehaviors().create().filter { it.name in XELEMENT_NAMES }
    }

    override fun onCreate() {
        super.onCreate()
        initLynx()
        host = ArktaHost(this)
        host.start()
    }

    private fun initLynx() {
        // Fresco backs LynxImageService (it must be initialised first); the
        // animated-gif/webp modules make data: URI GIFs animate.
        val factory = PoolFactory(PoolConfig.newBuilder().build())
        val config = ImagePipelineConfig.newBuilder(applicationContext).setPoolFactory(factory).build()
        Fresco.initialize(applicationContext, config)
        LynxServiceCenter.inst().registerService(LynxImageService.getInstance())
        LynxServiceCenter.inst().registerService(LynxLogService)
        // No LynxHttpService: the UI does no networking (all of it is in the backend).

        LynxEnv.inst().init(this, null, AssetTemplateProvider(this), null)
        LynxEnv.inst().registerModule("bridge", BridgeModule::class.java)
        // Lynx looks font families up in its own cache, not the system's, so `monospace`
        // (code in messages) would fall back to the normal typeface. Give it the system's.
        for (style in intArrayOf(Typeface.NORMAL, Typeface.BOLD, Typeface.ITALIC, Typeface.BOLD_ITALIC)) {
            TypefaceCache.cacheTypeface("monospace", style, Typeface.create(Typeface.MONOSPACE, style))
        }
    }

    override fun onTerminate() {
        // Only called on emulators; on devices the process is killed and the
        // backend sees EOF on stdin.
        host.stop()
        super.onTerminate()
    }
}
