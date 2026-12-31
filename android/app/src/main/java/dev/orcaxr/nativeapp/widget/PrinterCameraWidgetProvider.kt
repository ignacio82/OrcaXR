package dev.orcaxr.nativeapp.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PrinterCameraWidgetProvider : AppWidgetProvider() {

    companion object {
        const val ACTION_REFRESH = "dev.orcaxr.nativeapp.widget.ACTION_REFRESH"
        private const val GO_ASYNC_TIMEOUT_MS = 8_000L
        private val batchExecutor = Executors.newCachedThreadPool()
    }

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        if (appWidgetIds.isEmpty()) return
        val pending = goAsync()
        val app = context.applicationContext
        batchExecutor.execute {
            try {
                PrinterCameraWidgetFetcher.fetchBatchBlocking(app, appWidgetIds, GO_ASYNC_TIMEOUT_MS)
            } finally {
                pending.finish()
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_REFRESH) {
            val appWidgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                val pending = goAsync()
                val app = context.applicationContext
                PrinterCameraWidgetFetcher.showRefreshing(app, appWidgetId)
                batchExecutor.execute {
                    try {
                        PrinterCameraWidgetFetcher.fetchBatchBlocking(app, intArrayOf(appWidgetId), GO_ASYNC_TIMEOUT_MS)
                    } finally {
                        pending.finish()
                    }
                }
            }
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        super.onAppWidgetOptionsChanged(context, appWidgetManager, appWidgetId, newOptions)
        val minWidthDp = newOptions.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 180)
        PrinterCameraWidgetFetcher.updateWidgetWidth(context.applicationContext, appWidgetId, minWidthDp)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        for (appWidgetId in appWidgetIds) {
            PrinterCameraWidgetFetcher.forgetWidget(appWidgetId)
            PrinterCameraWidgetPrefs.deleteConfig(context, appWidgetId)
        }
    }
}
