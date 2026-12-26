package com.jianzhang.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;
import com.jianzhang.app.autobook.AutoBookPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(AutoBookPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
