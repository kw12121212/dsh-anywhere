package work.keepwriting.dshanywhere

import android.Manifest
import android.content.pm.PackageManager
import android.util.Size
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import work.keepwriting.core.DeviceEnrollment
import work.keepwriting.core.QrScan
import java.util.concurrent.Executors

/**
 * 绑定家里电脑（phone-home-access/bind-by-scan）：扫码或粘贴 → 两边核对指纹 → 确认一次。
 * [onDone] 在绑定成功后调用，[onClose] 为离开本页。
 */
@Composable
fun HomeBindScreen(graph: AppGraph, onDone: () -> Unit, onClose: () -> Unit) {
    val flow = graph.homeBinding
    val step = flow.step
    val close = { flow.cancel(); flow.reset(); onClose() }
    BackHandler { if (step !is HomeBindingFlow.Step.Confirming) close() }
    LaunchedEffect(step) {
        if (step == HomeBindingFlow.Step.Done) {
            flow.reset()
            onDone()
        }
    }
    Surface(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp)) {
                TextButton(onClick = close, enabled = step !is HomeBindingFlow.Step.Confirming) { Text(tr("返回", "Back")) }
            }
            Text(tr("绑定家里电脑", "Bind your home computer"), style = MaterialTheme.typography.headlineMedium)
            Spacer(Modifier.height(16.dp))
            Column(modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                when (step) {
                    is HomeBindingFlow.Step.Waiting -> WaitingForHome(step, onCancel = { flow.cancel() })
                    HomeBindingFlow.Step.Confirming -> Working(tr("家里已同意。请用指纹或锁屏密码确认，然后等待登录完成", "Your home computer agreed. Confirm with your fingerprint or screen lock, then wait for sign-in"))
                    is HomeBindingFlow.Step.Unconfirmed -> {
                        Text(step.message, style = MaterialTheme.typography.bodyMedium)
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            OutlinedButton(onClick = { flow.cancel() }) { Text(tr("放弃", "Give up")) }
                            Button(onClick = { flow.confirmAgain() }) { Text(tr("再次确认", "Confirm again")) }
                        }
                        Text(
                            tr("放弃后，请在家里电脑上吊销刚才同意的这台设备", "If you give up, revoke the device you just approved on your home computer"),
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    else -> CodeInput(error = (step as? HomeBindingFlow.Step.Failed)?.message, onCode = { flow.start(it) })
                }
            }
        }
    }
}

@Composable
private fun WaitingForHome(step: HomeBindingFlow.Step.Waiting, onCancel: () -> Unit) {
    val fingerprint = step.fingerprint
    step.pairing?.let { PairingCode(it) }
    if (fingerprint == null || (step.remote && step.pairing == null)) {
        Working(tr("正在连接家里电脑", "Connecting to your home computer"))
    } else {
        Text(
            if (step.remote) tr("配对码通过后，运维会在私聊里发来一串指纹，与下面的完全一致才回复确认", "After the pairing code is accepted, your operator sends you a fingerprint in a private chat. Approve only if it matches this one exactly")
            else tr("请在家里电脑上核对这串指纹，一致再按 y", "Check this fingerprint on your home computer. Press y only if it matches"),
            style = MaterialTheme.typography.bodyMedium,
        )
        Text(fingerprint, style = MaterialTheme.typography.headlineSmall)
        Working(tr("等待家里电脑确认，最长 5 分钟", "Waiting for your home computer, up to 5 minutes"))
    }
    OutlinedButton(onClick = onCancel) { Text(tr("取消", "Cancel")) }
}

/** 远程登记的配对码与目标。只显示，不放进通知、剪贴板或任何保存的状态。 */
@Composable
private fun PairingCode(pairing: DeviceEnrollment.Pairing) {
    Text(tr("配对码", "Pairing code"), style = MaterialTheme.typography.labelLarge)
    Text(pairing.code.chunked(3).joinToString(" "), style = MaterialTheme.typography.displayMedium)
    Text(tr("正在登记到 ${pairing.host}，设备名「${pairing.label}」", "Binding to ${pairing.host} as “${pairing.label}”"), style = MaterialTheme.typography.bodyMedium)
    Text(
        tr("只有这次登记是你本人在这台手机上发起的，才把配对码私聊发给运维。不要发到群里，也不要给其他人", "Send this code to your operator in a private chat only if you started this on this phone yourself. Never post it in a group or give it to anyone else"),
        style = MaterialTheme.typography.bodyMedium,
    )
}

@Composable
private fun Working(text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
        Text(text, style = MaterialTheme.typography.bodyMedium)
    }
}

/** 扫码与粘贴两种输入；相机权限只在点「扫码」时申请。 */
@Composable
private fun CodeInput(error: String?, onCode: (String) -> Unit) {
    val context = LocalContext.current
    var pasted by remember { mutableStateOf("") }
    var scanning by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        scanning = granted
        if (!granted) notice = tr("没有相机权限，不能扫码。可以在系统设置里允许，或在下面粘贴文字", "No camera permission, so scanning is unavailable. Allow it in system settings, or paste the text below")
    }
    Text(
        tr("手机连着家里的 Wi-Fi，在家里电脑上运行登记命令 dsh-authgw onboard，然后扫描它显示的二维码", "With the phone on your home Wi-Fi, run dsh-authgw onboard on your home computer, then scan the QR code it shows"),
        style = MaterialTheme.typography.bodyMedium,
    )
    if (error != null) Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
    if (scanning) {
        QrCamera(
            onSeen = { seen ->
                when (seen) {
                    is QrScan.Seen.Home -> { scanning = false; notice = null; onCode(seen.text) }
                    QrScan.Seen.Other -> notice = tr("扫到的不是绑定码", "That is not a binding code")
                }
            },
            onUnavailable = { scanning = false; notice = tr("相机打不开，请在下面粘贴文字", "The camera is unavailable. Paste the text below") },
        )
        OutlinedButton(onClick = { scanning = false }) { Text(tr("停止扫码", "Stop scanning")) }
    } else {
        Button(onClick = {
            notice = null
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) scanning = true
            else permission.launch(Manifest.permission.CAMERA)
        }) { Text(tr("扫码", "Scan")) }
    }
    notice?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    Text(tr("或者粘贴二维码下面的那行文字", "Or paste the line shown under the QR code"), style = MaterialTheme.typography.labelLarge)
    OutlinedTextField(
        value = pasted,
        onValueChange = { pasted = it },
        label = { Text(tr("以 dsh1; 开头的整行文字", "The whole line starting with dsh1;")) },
        // 里面有注册码：不显示，也不让输入法记住
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        singleLine = true,
        modifier = Modifier.fillMaxWidth(),
    )
    Button(onClick = { val text = pasted; pasted = ""; onCode(text) }, enabled = pasted.isNotBlank()) { Text(tr("开始绑定", "Start binding")) }
}

/** 相机预览与识别；离开组合即释放相机。同一结果只回调一次。 */
@Composable
private fun QrCamera(onSeen: (QrScan.Seen) -> Unit, onUnavailable: () -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val seen by rememberUpdatedState(onSeen)
    val unavailable by rememberUpdatedState(onUnavailable)
    val preview = remember { PreviewView(context).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE } }
    val label = tr("相机画面，对准家里电脑上的二维码", "Camera view. Point it at the QR code on your home computer")
    AndroidView(
        factory = { preview },
        modifier = Modifier.fillMaxWidth().aspectRatio(1f).clip(MaterialTheme.shapes.medium).semantics { contentDescription = label },
    )
    DisposableEffect(owner) {
        val main = ContextCompat.getMainExecutor(context)
        val worker = Executors.newSingleThreadExecutor()
        var last: QrScan.Seen? = null
        var disposed = false
        val future = ProcessCameraProvider.getInstance(context)
        future.addListener({
            if (disposed) return@addListener
            try {
                val view = Preview.Builder().build().apply { setSurfaceProvider(preview.surfaceProvider) }
                val analysis = ImageAnalysis.Builder()
                    .setResolutionSelector(
                        ResolutionSelector.Builder()
                            .setResolutionStrategy(ResolutionStrategy(Size(1280, 960), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build(),
                    )
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                analysis.setAnalyzer(worker) { image ->
                    val found = image.use {
                        val plane = it.planes[0]
                        val luma = ByteArray(plane.buffer.remaining()).also(plane.buffer::get)
                        QrScan.read(luma, it.width, it.height, plane.rowStride)
                    }
                    if (found != null) main.execute {
                        if (!disposed && found != last) {
                            last = found
                            seen(found)
                        }
                    }
                }
                future.get().apply {
                    unbindAll()
                    bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, view, analysis)
                }
            } catch (_: Exception) { // 没有后置相机、被占用或被系统策略禁用
                unavailable()
            }
        }, main)
        onDispose {
            disposed = true
            if (future.isDone) runCatching { future.get().unbindAll() }
            worker.shutdown()
        }
    }
}
