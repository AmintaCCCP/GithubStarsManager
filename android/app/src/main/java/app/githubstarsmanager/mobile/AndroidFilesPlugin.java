package app.githubstarsmanager.mobile;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "AndroidFiles")
public class AndroidFilesPlugin extends Plugin {
    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("name");
        String mimeType = call.getString("mimeType");
        if (name == null || name.trim().isEmpty() || mimeType == null || call.getString("text") == null) {
            call.reject("A file name, MIME type and text are required.");
            return;
        }

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mimeType)
            .putExtra(Intent.EXTRA_TITLE, name);
        try {
            startActivityForResult(call, intent, "documentSelected");
        } catch (RuntimeException exception) {
            call.reject("Unable to open the Android file picker.", exception);
        }
    }

    @ActivityCallback
    private void documentSelected(PluginCall call, ActivityResult result) {
        if (call == null) return;

        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }

        getBridge().execute(() -> {
            try {
                OutputStream output = getContext().getContentResolver().openOutputStream(uri, "wt");
                if (output == null) throw new IOException("Unable to open the selected file.");
                try (OutputStreamWriter writer = new OutputStreamWriter(output, StandardCharsets.UTF_8)) {
                    writer.write(call.getString("text"));
                }
                call.resolve(new JSObject().put("saved", true));
            } catch (IOException | RuntimeException exception) {
                call.reject("Unable to save the selected file.", exception);
            }
        });
    }
}
