import { Router } from "express";
import { MercadoPagoConfig, Preference, Payment } from "mercadopago";
import { pool } from "../db.js"; // Verifica si en tus otras rutas es `import pool` o `import { pool }`

const router = Router();

const mpClient = new MercadoPagoConfig({
  accessToken: process.env.MP_ACCESS_TOKEN,
});

// POST /api/mercadopago/crear-preferencia
router.post("/crear-preferencia", async (req, res) => {
  const { nombre_invitado, email_invitado, mensaje, items } = req.body;

  if (!nombre_invitado?.trim() || !Array.isArray(items) || items.length === 0) {
    return res
      .status(400)
      .json({ error: "Faltan datos del invitado o regalos seleccionados" });
  }

  const dbClient = await pool.connect();

  try {
    await dbClient.query("BEGIN");

    // 1. Obtener precios reales desde Neon
    const ids = items.map((i) => Number(i.regalo_id));
    const { rows: regalosDB } = await dbClient.query(
      "SELECT id, titulo, precio FROM regalos WHERE id = ANY($1::int[])",
      [ids]
    );

    const mapaRegalos = new Map(regalosDB.map((r) => [r.id, r]));
    let montoTotal = 0;
    const itemsValidados = [];

    for (const item of items) {
      const regalo = mapaRegalos.get(Number(item.regalo_id));
      const cantidad = Number(item.cantidad);
      if (!regalo || !Number.isInteger(cantidad) || cantidad <= 0) {
        throw new Error("Regalo o cantidad inválida");
      }
      montoTotal += Number(regalo.precio) * cantidad;
      itemsValidados.push({
        regalo_id: regalo.id,
        titulo: regalo.titulo,
        precio_unitario: Number(regalo.precio),
        cantidad,
      });
    }

    // 2. Guardar aporte en Neon como 'pendiente'
    const { rows: aporteRows } = await dbClient.query(
        `INSERT INTO aportes (nombre_invitado, email_invitado, mensaje, monto_total, estado, metodo_pago)
        VALUES ($1, $2, $3, $4, 'pendiente', 'mercadopago')
        RETURNING id`,
    [
    nombre_invitado.trim(),
    email_invitado?.trim() || null,
    mensaje?.trim() || null,
    montoTotal,
    ]
    );

    const aporteId = aporteRows[0].id;

    // 3. Guardar detalle de ítems
    for (const it of itemsValidados) {
      await dbClient.query(
        `INSERT INTO aporte_items (aporte_id, regalo_id, cantidad, precio_unitario)
         VALUES ($1, $2, $3, $4)`,
        [aporteId, it.regalo_id, it.cantidad, it.precio_unitario]
      );
    }

    // 4. Crear preferencia en Mercado Pago (Checkout Pro)
    const frontendUrl = process.env.FRONTEND_URL || "https://barbara-y-daniel.vercel.app";
    const backendUrl = process.env.BACKEND_URL || "https://barbara-y-daniel-api.onrender.com";

    const preference = new Preference(mpClient);
    const mpResponse = await preference.create({
      body: {
        items: itemsValidados.map((it) => ({
          id: String(it.regalo_id),
          title: it.titulo,
          quantity: it.cantidad,
          unit_price: it.precio_unitario,
          currency_id: "CLP",
        })),
        payer: {
          name: nombre_invitado.trim(),
          ...(email_invitado?.trim() ? { email: email_invitado.trim() } : {}),
        },
        external_reference: String(aporteId),
        back_urls: {
          success: `${frontendUrl}/regalos?pago=exitoso&aporte=${aporteId}`,
          failure: `${frontendUrl}/regalos?pago=fallido&aporte=${aporteId}`,
          pending: `${frontendUrl}/regalos?pago=pendiente&aporte=${aporteId}`,
        },
        auto_return: "approved",
        notification_url: `${backendUrl}/api/mercadopago/webhook`,
      },
    });

    await dbClient.query("COMMIT");

    res.json({
      aporte_id: aporteId,
      init_point: mpResponse.init_point,
    });
  } catch (err) {
    await dbClient.query("ROLLBACK");
    console.error("Error creando preferencia Mercado Pago:", err);
    res
      .status(500)
      .json({ error: "No se pudo iniciar el pago con Mercado Pago" });
  } finally {
    dbClient.release();
  }
});

// POST /api/mercadopago/webhook — Recibe notificación automática de pago
router.post("/webhook", async (req, res) => {
  try {
    const type = req.body?.type || req.query?.type || req.query?.topic;
    const paymentId =
      req.body?.data?.id || req.query?.["data.id"] || req.query?.id;

    if (type !== "payment" || !paymentId) {
      return res.sendStatus(200);
    }

    const payment = new Payment(mpClient);
    const pago = await payment.get({ id: paymentId });

    const aporteId = pago.external_reference;
    if (pago.status === "approved" && aporteId) {
      await pool.query(
        "UPDATE aportes SET estado = 'recibido' WHERE id = $1",
        [aporteId]
      );
      console.log(`Aporte #${aporteId} confirmado vía Mercado Pago (pago ${paymentId})`);
    }

    res.sendStatus(200);
  } catch (err) {
    console.error("Error en webhook Mercado Pago:", err);
    res.sendStatus(500);
  }
});

export default router;