import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lite_app/widgets/version_app.dart';
import 'package:package_info_plus/package_info_plus.dart';

void main() {
  testWidgets('enseña la versión instalada, no una constante del código',
      (tester) async {
    PackageInfo.setMockInitialValues(
      appName: 'Mobilink Assist Lite',
      packageName: 'com.mobilink.assist_lite',
      version: '1.0.4',
      buildNumber: '174',
      buildSignature: '',
    );

    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: VersionApp())),
    );
    // Primer fotograma: el Future aún no ha respondido y no se pinta nada. Un
    // hueco que aparece y desaparece movería la cabecera entera.
    expect(find.text(''), findsOneWidget);

    await tester.pumpAndSettle();
    expect(find.text('v1.0.4 (174)'), findsOneWidget);
  });
}
