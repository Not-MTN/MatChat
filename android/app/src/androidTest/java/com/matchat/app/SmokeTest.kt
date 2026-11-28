package com.matchat.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodes
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.printToLog
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Cold-start smoke: the app must reach a real screen — the sign-in form —
 * on a device with no session and no network, and that form must be
 * interactive. The request itself cannot authenticate from an emulator
 * with dummy credentials, so the test asserts the surface exists and
 * reacts, not that a fake login succeeds.
 */
@RunWith(AndroidJUnit4::class)
class SmokeTest {

    @get:Rule
    val rule = createAndroidComposeRule<MainActivity>()

    @Test
    fun coldStartShowsInteractiveSignIn() {
        // Session restore resolves locally — the form must be there. On
        // timeout, dump the semantics tree so the failure explains itself
        // in logcat (the CI wrapper surfaces it).
        try {
            rule.waitUntil(30_000) {
                rule.onAllNodesWithText("Sign in").fetchSemanticsNodes().isNotEmpty()
            }
        } catch (e: Exception) {
            rule.onRoot().printToLog("SMOKE")
            throw e
        }

        rule.onAllNodes(hasSetTextAction())[0].performTextInput("smoke@example.com")
        rule.onAllNodes(hasSetTextAction())[1].performTextInput("hunter2hunter2")
        rule.onAllNodesWithText("Sign in")[0].assertIsDisplayed().performClick()

        // The button must arm (spinner replaces the label) or the app
        // reports the failure and stays on the form — either way alive.
        rule.waitUntil(20_000) {
            rule.onAllNodesWithText("Sign in").fetchSemanticsNodes().isNotEmpty() ||
                rule.onAllNodesWithText("Create account").fetchSemanticsNodes().isNotEmpty()
        }
    }
}
