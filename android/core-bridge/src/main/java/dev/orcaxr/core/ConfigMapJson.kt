package dev.orcaxr.core

/**
 * Complete, pure-Kotlin RFC-8259 JSON object parser, merger, and canonical
 * serializer for project and slicing configuration maps.
 *
 * Unlike ad-hoc flat parsers, this faithfully preserves arrays (`List<Any?>`),
 * nested objects (`Map<String, Any?>`), strings (with full UTF-16 escape
 * handling including lone surrogates), booleans, exact integers/decimals, and
 * nulls, and writes canonical JSON with keys in exact UTF-16 code-unit order
 * matching `orcaxr_contracts::canonical`.
 */
object ConfigMapJson {
    private const val MAX_DEPTH = 64

    /** Parses a JSON object string into a mutable key-value map, or empty on blank/invalid input. */
    fun parseObject(json: String): LinkedHashMap<String, Any?> {
        val parser = Parser(json)
        parser.skipWhitespace()
        if (parser.peek() != '{') return LinkedHashMap()
        val value = parser.parseObject(0) ?: return LinkedHashMap()
        return value
    }

    /**
     * Overlays all keys from [overlayJson] onto [baseJson], preserving all
     * value types and key order (UTF-16 sorted). Fast-paths when either side
     * is an empty JSON object `{}`.
     */
    fun merge(baseJson: String, overlayJson: String): String {
        val trimmedOverlay = overlayJson.trim()
        if (trimmedOverlay.isEmpty() || trimmedOverlay == "{}") return baseJson
        val trimmedBase = baseJson.trim()
        if (trimmedBase.isEmpty() || trimmedBase == "{}") return overlayJson
        val merged = parseObject(baseJson)
        val overlay = parseObject(overlayJson)
        if (overlay.isEmpty()) return baseJson
        if (merged.isEmpty()) return overlayJson
        merged.putAll(overlay)
        return serializeObject(merged)
    }

    /** Serializes a map as canonical JSON with UTF-16 key ordering. */
    fun serializeObject(map: Map<String, Any?>): String {
        val sb = StringBuilder()
        writeObject(sb, map)
        return sb.toString()
    }

    private fun writeValue(sb: StringBuilder, value: Any?) {
        when (value) {
            null -> sb.append("null")
            is Boolean -> sb.append(if (value) "true" else "false")
            is Byte, is Short, is Int, is Long -> sb.append(value.toString())
            is Double -> {
                if (!value.isFinite()) {
                    sb.append("null")
                } else if (value == 0.0) {
                    sb.append('0')
                } else {
                    val asLong = value.toLong()
                    if (asLong.toDouble() == value && value > -9007199254740992.0 && value < 9007199254740992.0) {
                        sb.append(asLong)
                    } else {
                        sb.append(value.toString())
                    }
                }
            }
            is Float -> writeValue(sb, value.toDouble())
            is Number -> sb.append(value.toString())
            is String -> writeString(sb, value)
            is List<*> -> {
                sb.append('[')
                for (i in value.indices) {
                    if (i > 0) sb.append(',')
                    writeValue(sb, value[i])
                }
                sb.append(']')
            }
            is Map<*, *> -> {
                val sorted = value.entries
                    .mapNotNull { (k, v) -> (k as? String)?.let { it to v } }
                    .sortedWith { a, b -> a.first.compareTo(b.first) }
                sb.append('{')
                for (i in sorted.indices) {
                    if (i > 0) sb.append(',')
                    writeString(sb, sorted[i].first)
                    sb.append(':')
                    writeValue(sb, sorted[i].second)
                }
                sb.append('}')
            }
            else -> writeString(sb, value.toString())
        }
    }

    private fun writeObject(sb: StringBuilder, map: Map<String, Any?>) {
        val sorted = map.entries.sortedWith { a, b -> a.key.compareTo(b.key) }
        sb.append('{')
        for (i in sorted.indices) {
            if (i > 0) sb.append(',')
            writeString(sb, sorted[i].key)
            sb.append(':')
            writeValue(sb, sorted[i].value)
        }
        sb.append('}')
    }

    private fun writeString(sb: StringBuilder, text: String) {
        sb.append('"')
        var i = 0
        while (i < text.length) {
            val c = text[i]
            when (c) {
                '\\' -> sb.append("\\\\")
                '"' -> sb.append("\\\"")
                '\b' -> sb.append("\\b")
                '\u000c' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (c.code < 0x20) {
                        appendUnicodeEscape(sb, c)
                    } else if (c.isHighSurrogate()) {
                        val next = text.getOrNull(i + 1)
                        if (next != null && next.isLowSurrogate()) {
                            sb.append(c)
                            sb.append(next)
                            i++
                        } else {
                            appendUnicodeEscape(sb, c)
                        }
                    } else if (c.isLowSurrogate()) {
                        appendUnicodeEscape(sb, c)
                    } else {
                        sb.append(c)
                    }
                }
            }
            i++
        }
        sb.append('"')
    }

    private fun appendUnicodeEscape(sb: StringBuilder, c: Char) {
        sb.append("\\u")
        val code = c.code
        sb.append(HEX[(code ushr 12) and 0xf])
        sb.append(HEX[(code ushr 8) and 0xf])
        sb.append(HEX[(code ushr 4) and 0xf])
        sb.append(HEX[code and 0xf])
    }

    private const val HEX = "0123456789abcdef"

    private class Parser(private val text: String) {
        private var pos = 0
        private val len = text.length

        fun peek(): Char = if (pos < len) text[pos] else '\u0000'

        fun skipWhitespace() {
            while (pos < len) {
                when (text[pos]) {
                    ' ', '\t', '\r', '\n' -> pos++
                    else -> return
                }
            }
        }

        fun parseObject(depth: Int): LinkedHashMap<String, Any?>? {
            if (depth > MAX_DEPTH || pos >= len || text[pos] != '{') return null
            pos++ // '{'
            val map = LinkedHashMap<String, Any?>()
            skipWhitespace()
            if (pos < len && text[pos] == '}') {
                pos++
                return map
            }
            while (pos < len) {
                skipWhitespace()
                val key = parseString() ?: return null
                skipWhitespace()
                if (pos >= len || text[pos] != ':') return null
                pos++
                skipWhitespace()
                val value = parseValue(depth + 1)
                if (value === INVALID) return null
                map[key] = value
                skipWhitespace()
                if (pos >= len) return null
                when (text[pos]) {
                    ',' -> pos++
                    '}' -> {
                        pos++
                        return map
                    }
                    else -> return null
                }
            }
            return null
        }

        private fun parseArray(depth: Int): ArrayList<Any?>? {
            if (depth > MAX_DEPTH || pos >= len || text[pos] != '[') return null
            pos++ // '['
            val list = ArrayList<Any?>()
            skipWhitespace()
            if (pos < len && text[pos] == ']') {
                pos++
                return list
            }
            while (pos < len) {
                skipWhitespace()
                val item = parseValue(depth + 1)
                if (item === INVALID) return null
                list.add(item)
                skipWhitespace()
                if (pos >= len) return null
                when (text[pos]) {
                    ',' -> pos++
                    ']' -> {
                        pos++
                        return list
                    }
                    else -> return null
                }
            }
            return null
        }

        private fun parseValue(depth: Int): Any? {
            if (depth > MAX_DEPTH || pos >= len) return INVALID
            return when (text[pos]) {
                '{' -> parseObject(depth) ?: INVALID
                '[' -> parseArray(depth) ?: INVALID
                '"' -> parseString() ?: INVALID
                't' -> if (text.startsWith("true", pos)) { pos += 4; true } else INVALID
                'f' -> if (text.startsWith("false", pos)) { pos += 5; false } else INVALID
                'n' -> if (text.startsWith("null", pos)) { pos += 4; null } else INVALID
                '-', in '0'..'9' -> parseNumber()
                else -> INVALID
            }
        }

        private fun parseString(): String? {
            if (pos >= len || text[pos] != '"') return null
            pos++
            val sb = StringBuilder()
            while (pos < len) {
                val c = text[pos++]
                if (c == '"') return sb.toString()
                if (c == '\\') {
                    if (pos >= len) return null
                    when (val esc = text[pos++]) {
                        '"', '\\', '/' -> sb.append(esc)
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000c')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            if (pos + 4 > len) return null
                            val hex = text.substring(pos, pos + 4)
                            pos += 4
                            val code = hex.toIntOrNull(16) ?: return null
                            sb.append(code.toChar())
                        }
                        else -> return null
                    }
                } else {
                    sb.append(c)
                }
            }
            return null
        }

        private fun parseNumber(): Any {
            val start = pos
            var isFloat = false
            if (pos < len && text[pos] == '-') pos++
            if (pos >= len) return INVALID
            while (pos < len && text[pos] in '0'..'9') pos++
            if (pos < len && text[pos] == '.') {
                isFloat = true
                pos++
                while (pos < len && text[pos] in '0'..'9') pos++
            }
            if (pos < len && (text[pos] == 'e' || text[pos] == 'E')) {
                isFloat = true
                pos++
                if (pos < len && (text[pos] == '+' || text[pos] == '-')) pos++
                while (pos < len && text[pos] in '0'..'9') pos++
            }
            val token = text.substring(start, pos)
            if (!isFloat) {
                token.toLongOrNull()?.let { return it }
            }
            val d = token.toDoubleOrNull()
            return if (d != null && d.isFinite()) d else INVALID
        }
    }

    private object INVALID
}
