package work.keepwriting.core

/**
 * 组合期冻结聊天行快照（diag b1c7d5db）。
 *
 * Compose 的 items(List) 把 list[index] 读取延迟到测量期（LazyDsl 内联 contentType/item lambda）；
 * 聊天行列表（mutableStateListOf）由后台线程并发增删，测量期按旧索引读活表会越界崩溃
 * （IndexOutOfBoundsException: index 198, size 110）。组合期调用本函数取副本，
 * 测量期只读副本，索引恒有效。
 */
fun <T> chatRowsSnapshot(rows: List<T>): List<T> = ArrayList(rows)
