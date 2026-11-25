package com.quikpair.billing

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

/**
 * Photos taken with a page's "Take photo" button (MainActivity.openCamera): the camera app writes the picture into the
 * app's own cache through this provider, and the page uploads it from there. Nothing lands in the tablet's gallery — an
 * ID proof or a customer's phone stays out of it — and a photo is deleted after a day. Not exported: another app can
 * only reach the one file it was handed (the camera app, for that one picture).
 */
class CaptureProvider : ContentProvider() {
    override fun onCreate() = true

    private fun fileOf(uri: Uri): File {
        val name = uri.lastPathSegment ?: throw FileNotFoundException()
        if (!NAME.matches(name)) throw FileNotFoundException(name)
        return File(dir(context ?: throw FileNotFoundException()), name)
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor =
        ParcelFileDescriptor.open(fileOf(uri), ParcelFileDescriptor.parseMode(mode))

    override fun getType(uri: Uri): String = "image/jpeg"

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        val file = fileOf(uri)
        val columns = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        return MatrixCursor(columns, 1).apply {
            addRow(columns.map { c -> when (c) { OpenableColumns.DISPLAY_NAME -> file.name; OpenableColumns.SIZE -> file.length(); else -> null } })
        }
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

    companion object {
        private val NAME = Regex("^photo-[0-9]+\\.jpg$")
        private const val KEEP_MS = 24 * 3600_000L

        fun dir(context: Context) = File(context.cacheDir, "captures").apply { mkdirs() }
        fun newFile(context: Context) = File(dir(context), "photo-${System.currentTimeMillis()}.jpg")
        fun uriFor(context: Context, file: File): Uri = Uri.parse("content://${context.packageName}.captures/${file.name}")

        /** Drop photos older than a day (uploaded long ago, or never chosen). */
        fun clean(context: Context) {
            val old = System.currentTimeMillis() - KEEP_MS
            dir(context).listFiles()?.forEach { if (it.lastModified() < old) it.delete() }
        }
    }
}
