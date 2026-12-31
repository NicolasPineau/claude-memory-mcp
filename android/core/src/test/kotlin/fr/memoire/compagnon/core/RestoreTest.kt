package fr.memoire.compagnon.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RestoreTest {
    private val pkg = "a.coach"
    private val service = "a.coach/a.coach.Voix"

    @Test fun `ajoute le service sans toucher aux autres`() {
        assertEquals(service, Restore.with(null, pkg, service))
        assertEquals(service, Restore.with("null", pkg, service))
        assertEquals("b.lecteur/.S:$service", Restore.with("b.lecteur/.S", pkg, service))
        assertEquals("b.lecteur/.S:$service", Restore.with("$service:b.lecteur/.S", pkg, service))
        assertEquals("b.lecteur/.S", Restore.without("$service:b.lecteur/.S", pkg))
        assertEquals("", Restore.without(service, pkg))
    }

    @Test fun `reconnait son service, pas celui d'une appli au nom voisin`() {
        assertTrue(Restore.has("b.lecteur/.S:$service", pkg))
        assertFalse(Restore.has("a.coach.autre/.S", pkg))
        assertFalse(Restore.has(null, pkg))
    }

    @Test fun `plafond par heure`() {
        var times = emptyList<Long>()
        repeat(Restore.MAX) { times = Restore.allow(times, 1000L + it)!! }
        assertNull(Restore.allow(times, 2000L))
        assertEquals(1, Restore.allow(times, 2000L + Restore.WINDOW_MS)!!.size)
    }
}
