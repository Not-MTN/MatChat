package com.matchat.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.printToLog
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Cold-start smoke: the app must reach a real screen — the sign-in surface —
 * on a device with no session and no network. This is the floor every other
 * screen stands on. The sign-in request itself cannot authenticate from an
 * emulator with dummy credentials, so the test asserts the surface is there
 * AND interactive, not that a fake login succeeds.
 */
@RunWith(AndroidJUnit4::class)
class SmokeTest {

    @get:Rule
    val rule = createAndroidComposeRule<MainActivity>()

    @Test
    fun coldStartShowsInteractiveSignIn() {
        // Session restore renders a brief splash with no text — wait for the
        // actual login surface before asserting anything. On timeout, dump
        // the semantics tree so the failure explains itself in logcat.
        try {
            rule.waitUntil(30_000) {
                rule.onAllNodesWithText("Continue with Email").fetchSemanticsNodes().isNotEmpty()
            }
        } catch (e: Exception) {
            rule.onRoot().printToLog("SMOKE")
            throw e
        }

        rule.onNodeWithText("Continue with Email").performClick()
        rule.onAllNodes(hasSetTextAction())[0].performTextInput("smoke@example.com")
        rule.onNodeWithText("Sign in", substring = true).assertIsDisplayed().performClick()

        // The button must arm: the progress label appears, or the app
        // reports the failure and stays on the form — either way alive.
        rule.waitUntil(20_000) {
            rule.onAllNodesWithText("Signing in...").fetchSemanticsNodes().isNotEmpty() ||
                rule.onAllNodesWithText("Sign in").fetchSemanticsNodes().isNotEmpty() ||
                rule.onAllNodesWithText("Chats").fetchSemanticsNodes().isNotEmpty()
        }
    }
}
