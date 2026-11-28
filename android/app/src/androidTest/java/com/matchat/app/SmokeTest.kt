package com.matchat.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Cold-start smoke: the app must reach a real screen — the sign-in surface —
 * on a device with no session and no network. This is the floor every other
 * screen stands on.
 */
@RunWith(AndroidJUnit4::class)
class SmokeTest {

    @get:Rule
    val rule = createAndroidComposeRule<MainActivity>()

    @Test
    fun coldStartShowsSignIn() {
        rule.onNodeWithText("MatChat").assertIsDisplayed()
        rule.onNodeWithText("Sign in", substring = true).assertIsDisplayed()
    }
}
