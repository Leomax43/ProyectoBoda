export const API_URL =
  import.meta.env.VITE_API_URL || "https://barbara-y-daniel-api.onrender.com";

// Reemplaza estos datos por la cuenta real donde recibirán las transferencias
export const DATOS_TRANSFERENCIA = {
  titular: "Bárbara Javiera Piñones Pastén",
  rut: "20.544.771-7",
  banco: "Coopeuch",
  tipoCuenta: "Cuenta Vista",
  numeroCuenta: "190767836",
  correo: "barbaritapipa@gmail.com",
};

export function formatCLP(monto) {
  return "$" + Number(monto || 0).toLocaleString("es-CL");
}