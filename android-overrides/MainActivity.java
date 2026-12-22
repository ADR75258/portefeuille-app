package be.portefeuille.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.util.Log;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import ee.forgr.capacitor.social.login.GoogleProvider;
import ee.forgr.capacitor.social.login.ModifiedMainActivityForSocialLoginPlugin;
import ee.forgr.capacitor.social.login.SocialLoginPlugin;
import java.io.IOException;
import java.io.OutputStream;

// Nodig om bij het aanmelden met Google toegang tot Google Sheets te kunnen vragen.
public class MainActivity extends BridgeActivity implements ModifiedMainActivityForSocialLoginPlugin {

  // Opent het venster "Opslaan als" van Android: de gebruiker kiest zelf een map (telefoon, Google Drive, ...).
  @CapacitorPlugin(name = "SaveFile")
  public static class SaveFilePlugin extends Plugin {

    @PluginMethod
    public void save(PluginCall call) {
      if (call.getString("name") == null || call.getString("data") == null) { call.reject("Naam of inhoud ontbreekt"); return; }
      Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
      intent.addCategory(Intent.CATEGORY_OPENABLE);
      intent.setType("application/pdf");
      intent.putExtra(Intent.EXTRA_TITLE, call.getString("name"));
      startActivityForResult(call, intent, "saved");
    }

    @ActivityCallback
    private void saved(PluginCall call, ActivityResult result) {
      if (call == null) return;
      Uri uri = result.getData() == null ? null : result.getData().getData();
      if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
        call.resolve(new JSObject().put("saved", false));
        return;
      }
      // niet op de hoofdthread: Google Drive kan het netwerk nodig hebben
      new Thread(() -> {
        try (OutputStream out = getContext().getContentResolver().openOutputStream(uri)) {
          if (out == null) throw new IOException("De gekozen map kan niet beschreven worden");
          out.write(Base64.decode(call.getString("data"), Base64.DEFAULT));
          out.flush();
        } catch (Exception e) {
          call.reject(e.getMessage() == null ? "Opslaan mislukt" : e.getMessage(), e);
          return;
        }
        call.resolve(new JSObject().put("saved", true));
      }).start();
    }
  }

  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(SaveFilePlugin.class);
    super.onCreate(savedInstanceState);
  }

  @Override
  public void onActivityResult(int requestCode, int resultCode, Intent data) {
    super.onActivityResult(requestCode, resultCode, data);
    if (requestCode >= GoogleProvider.REQUEST_AUTHORIZE_GOOGLE_MIN && requestCode < GoogleProvider.REQUEST_AUTHORIZE_GOOGLE_MAX) {
      PluginHandle handle = getBridge().getPlugin("SocialLogin");
      if (handle == null) { Log.i("Portefeuille", "SocialLogin niet gevonden"); return; }
      Plugin plugin = handle.getInstance();
      if (!(plugin instanceof SocialLoginPlugin)) return;
      ((SocialLoginPlugin) plugin).handleGoogleLoginIntent(requestCode, data);
    }
  }

  @Override
  public void IHaveModifiedTheMainActivityForTheUseWithSocialLoginPlugin() {}
}
