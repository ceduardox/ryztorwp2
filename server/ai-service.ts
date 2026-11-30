import OpenAI from "openai";
import { storage } from "./storage";
import type { Message, Product } from "@shared/schema";

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});
const DEFAULT_PUBLIC_BASE_URL = "https://ryzapp.org";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
const DEFAULT_GEMINI_MODEL = "gemini-2.0-flash";
const DEFAULT_GROQ_MODEL = "llama-3.3-70b-versatile";
const DEFAULT_DEEPSEEK_MODEL = "deepseek-flash";
const DEFAULT_MUSE_MODEL = "muse-spark-1.3-contributor";

type AiProvider = "openai" | "gemini" | "groq" | "deepseek" | "muse";

// Order status type
export type OrderStatus = 'pending' | 'ready' | 'delivered' | null;

// Normalize text: lowercase and remove accents
function normalize(text: string): string {
  return text.toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

// Search products by matching name or keywords against user message
function findMatchingProducts(userMessage: string, products: Product[]): Product[] {
  const normalizedMessage = normalize(userMessage);
  
  return products.filter(product => {
    // Check full product name (normalized)
    const normalizedName = normalize(product.name);
    if (normalizedMessage.includes(normalizedName)) {
      return true;
    }
    
    // Check individual words in product name (>2 chars)
    const nameWords = normalizedName.split(/\s+/).filter(w => w.length > 2);
    const nameMatch = nameWords.some(word => normalizedMessage.includes(word));
    
    // Check keywords (normalized)
    const keywordsMatch = product.keywords?.split(/[,\s]+/)
      .filter(k => k.length > 2)
      .some(keyword => normalizedMessage.includes(normalize(keyword)));
    
    return nameMatch || keywordsMatch;
  });
}

// Check if message is asking about products in general
function isProductQuery(userMessage: string): boolean {
  const generalKeywords = [
    "precio", "costo", "cuánto", "cuanto", "producto", "catálogo", "catalogo",
    "comprar", "pedir", "disponible", "tienen", "hay", "busco", "quiero",
    "necesito", "promoción", "promocion", "descuento", "oferta", "stock",
    "venden", "qué venden", "que venden", "lista", "opciones"
  ];
  const lowerMessage = userMessage.toLowerCase();
  return generalKeywords.some(keyword => lowerMessage.includes(keyword));
}

// Only explicit catalog browsing should inject the full product list.
// Generic requests like "precio" should be handled by the system prompt,
// which may prefer a problem-based entry flow instead of direct product selection.
function isCatalogQuery(userMessage: string): boolean {
  const lowerMessage = userMessage.toLowerCase();
  const generalKeywords = [
    "producto",
    "productos",
    "catalogo",
    "catálogo",
    "tienen",
    "hay",
    "venden",
    "que venden",
    "qué venden",
    "lista",
    "opciones",
    "ver productos",
  ];

  return generalKeywords.some(keyword => lowerMessage.includes(keyword));
}

// Search for product context in conversation history
function findProductInHistory(recentMessages: Message[], products: Product[]): Product | null {
  // Look through recent messages for product mentions
  for (let i = recentMessages.length - 1; i >= 0; i--) {
    const msg = recentMessages[i];
    if (msg.text) {
      const matches = findMatchingProducts(msg.text, products);
      if (matches.length === 1) {
        return matches[0]; // Found a specific product in history
      }
    }
  }
  return null;
}

function resolvePublicImageUrl(imageUrl?: string | null): string {
  const value = (imageUrl || "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (!value.startsWith("/")) return value;
  const baseUrl = (process.env.APP_BASE_URL || DEFAULT_PUBLIC_BASE_URL).replace(/\/+$/, "");
  return `${baseUrl}${value}`;
}

function normalizeAiProvider(value?: string | null): AiProvider {
  if (value === "gemini" || value === "groq" || value === "deepseek" || value === "muse") return value;
  return "openai";
}

function getDefaultModelForProvider(provider: AiProvider): string {
  if (provider === "gemini") return DEFAULT_GEMINI_MODEL;
  if (provider === "groq") return DEFAULT_GROQ_MODEL;
  if (provider === "deepseek") return process.env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL;
  if (provider === "muse") return process.env.MUSE_MODEL || DEFAULT_MUSE_MODEL;
  return DEFAULT_OPENAI_MODEL;
}

async function requestOpenAiCompletion(params: {
  model: string;
  messages: any[];
  maxTokens: number;
  temperature: number;
}) {
  const completion = await openai.chat.completions.create({
    model: params.model,
    messages: params.messages,
    max_tokens: params.maxTokens,
    temperature: params.temperature,
  });

  return {
    responseText: completion.choices[0]?.message?.content || "",
    tokensUsed: completion.usage?.total_tokens || 0,
    providerUsed: "openai" as const,
  };
}

async function requestGroqCompletion(params: {
  model: string;
  messages: any[];
  maxTokens: number;
  temperature: number;
}) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not configured");
  }

  const groq = new OpenAI({
    apiKey,
    baseURL: "https://api.groq.com/openai/v1",
  });
  const completion = await groq.chat.completions.create({
    model: params.model,
    messages: params.messages,
    max_tokens: params.maxTokens,
    temperature: params.temperature,
  });

  return {
    responseText: completion.choices[0]?.message?.content || "",
    tokensUsed: completion.usage?.total_tokens || 0,
    providerUsed: "groq" as const,
  };
}

async function requestDeepSeekCompletion(params: {
  model: string;
  messages: any[];
  maxTokens: number;
  temperature: number;
}) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new Error("DEEPSEEK_API_KEY is not configured");
  }

  const deepseek = new OpenAI({
    apiKey,
    baseURL: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com/v1",
  });
  const completion = await deepseek.chat.completions.create({
    model: params.model,
    messages: params.messages,
    // DeepSeek es un modelo de razonamiento: con pocos tokens el "pensamiento" consume
    // el presupuesto y devuelve contenido vacio. Se sube el piso para evitarlo.
    max_tokens: Math.max(params.maxTokens, 2500),
    temperature: params.temperature,
  });

  return {
    responseText: completion.choices[0]?.message?.content || "",
    tokensUsed: completion.usage?.total_tokens || 0,
    providerUsed: "deepseek" as const,
  };
}

async function requestMuseCompletion(params: {
  model: string;
  messages: any[];
  maxTokens: number;
  temperature: number;
}) {
  const apiKey = process.env.MUSE_API_KEY;
  if (!apiKey) {
    throw new Error("MUSE_API_KEY is not configured");
  }

  const muse = new OpenAI({
    apiKey,
    baseURL: process.env.MUSE_BASE_URL || "https://api.meta.ai/v1",
  });
  const completion = await muse.chat.completions.create({
    model: params.model,
    messages: params.messages,
    max_tokens: Math.max(params.maxTokens, 1024),
    temperature: params.temperature,
  });

  return {
    responseText: completion.choices[0]?.message?.content || "",
    tokensUsed: completion.usage?.total_tokens || 0,
    providerUsed: "muse" as const,
  };
}

async function requestGeminiCompletion(params: {
  model: string;
  systemPrompt: string;
  conversationHistory: Array<{ role: "user" | "assistant"; content: string }>;
  userMessage: string;
  maxTokens: number;
  temperature: number;
}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured");
  }

  const contents = [
    ...params.conversationHistory.map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: message.content }],
    })),
    {
      role: "user",
      parts: [{ text: params.userMessage }],
    },
  ];

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${params.model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: params.systemPrompt }],
        },
        contents,
        generationConfig: {
          temperature: params.temperature,
          maxOutputTokens: params.maxTokens,
        },
      }),
    },
  );

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const errorMessage =
      payload?.error?.message ||
      payload?.message ||
      `Gemini request failed with status ${response.status}`;
    throw new Error(errorMessage);
  }

  const parts = payload?.candidates?.[0]?.content?.parts;
  const responseText = Array.isArray(parts)
    ? parts.map((part: any) => String(part?.text || "")).join("").trim()
    : "";
  const tokensUsed = Number(payload?.usageMetadata?.totalTokenCount || 0);

  return {
    responseText,
    tokensUsed,
    providerUsed: "gemini" as const,
  };
}

function getProductImageContext(product: Product) {
  const imageLines: string[] = [];
  const mainImage = resolvePublicImageUrl(product.imageUrl);
  const bottleImage = resolvePublicImageUrl(product.imageBottleUrl);
  const doseImage = resolvePublicImageUrl(product.imageDoseUrl);
  const ingredientsImage = resolvePublicImageUrl(product.imageIngredientsUrl);
  const testimonialImage1 = resolvePublicImageUrl(product.imageTestimonialUrl);
  const testimonialImage2 = resolvePublicImageUrl(product.imageTestimonial2Url);
  if (mainImage) imageLines.push(`Imagen principal: ${mainImage}`);
  if (bottleImage) imageLines.push(`Imagen frasco: ${bottleImage}`);
  if (doseImage) imageLines.push(`Imagen dosis: ${doseImage}`);
  if (ingredientsImage) imageLines.push(`Imagen ingredientes: ${ingredientsImage}`);
  if (testimonialImage1) imageLines.push(`Testimonio 1 (cliente real): ${testimonialImage1}`);
  if (testimonialImage2) imageLines.push(`Testimonio 2 (cliente real): ${testimonialImage2}`);
  return imageLines.join("\n");
}

// Genera un texto plano usando el proveedor de IA configurado (mismo que el agente).
export async function generatePlainAiText(
  systemPrompt: string,
  userPrompt: string,
  options?: { maxTokens?: number; temperature?: number },
): Promise<string> {
  const settings = await storage.getAiSettings();
  const provider = normalizeAiProvider(settings?.aiProvider);
  const model = settings?.model || getDefaultModelForProvider(provider);
  const maxTokens = options?.maxTokens ?? 900;
  const temperature = options?.temperature ?? 0.6;
  const messages: any[] = [
    { role: "system", content: systemPrompt || "" },
    { role: "user", content: userPrompt },
  ];

  try {
    if (provider === "deepseek") {
      const r = await requestDeepSeekCompletion({ model, messages, maxTokens, temperature });
      if (r.responseText?.trim()) return r.responseText.trim();
    } else if (provider === "groq") {
      const r = await requestGroqCompletion({ model, messages, maxTokens, temperature });
      if (r.responseText?.trim()) return r.responseText.trim();
    } else if (provider === "muse") {
      const r = await requestMuseCompletion({ model, messages, maxTokens, temperature });
      if (r.responseText?.trim()) return r.responseText.trim();
    } else if (provider === "gemini") {
      const r = await requestGeminiCompletion({
        model,
        systemPrompt: systemPrompt || "",
        conversationHistory: [],
        userMessage: userPrompt,
        maxTokens,
        temperature,
      });
      if (r.responseText?.trim()) return r.responseText.trim();
    }
  } catch (error) {
    console.error("[AI] generatePlainAiText provider failed. Falling back to OpenAI:", error);
  }

  const fallback = await requestOpenAiCompletion({
    model: getDefaultModelForProvider("openai"),
    messages,
    maxTokens,
    temperature,
  });
  return (fallback.responseText || "").trim();
}

export async function generateAiResponse(
  conversationId: number,
  userMessage: string,
  recentMessages: Message[],
  imageBase64?: string, // Optional: base64 encoded image for vision analysis
  advisorName?: string,
  systemPromptOverride?: string | null,
  forcedProductId?: number | null,
  imageMimeType?: string | null,
): Promise<{ response: string; imageUrl?: string; tokensUsed: number; orderReady?: boolean; needsHuman?: boolean; shouldCall?: boolean; isCandidate?: boolean; cotizarEnvio?: boolean } | null> {
  try {
    const [settings, allProducts, learnedRules] = await Promise.all([
      storage.getAiSettings(),
      storage.getProducts(),
      storage.getActiveLearnedRules(),
    ]);
    
    if (!settings?.enabled) {
      return null;
    }
    
    // Find products matching user's current message
    const matchingProducts = findMatchingProducts(userMessage, allProducts);
    
    // Get catalog from settings (fallback for products not in database)
    const catalog = settings.catalog || "";
    
    // SMART PRODUCT SEARCH LOGIC:
    // 1. First, AI uses instructions/system prompt
    // 2. If user mentions a product name, load that product info
    // 3. If asking specific question (like dosage) and no product in current message,
    //    look in conversation history for which product they're asking about
    
    let productContext = "";
    let productInContext: Product | null = null;

    if (forcedProductId != null) {
      const forcedProduct = allProducts.find((p) => p.id === Number(forcedProductId));
      if (forcedProduct) {
        productContext = `${forcedProduct.name} - ${forcedProduct.price || "Consultar precio"}${forcedProduct.comboQty ? `\nCOMBO: ${forcedProduct.comboQty} por ${forcedProduct.comboPrice || "Consultar"}` : ""}\n${forcedProduct.description || ""}\n${getProductImageContext(forcedProduct)}`;
        productInContext = forcedProduct;
      }
    }

    if (productInContext) {
      // Producto fijado por el prompt del anuncio: no sobreescribir con la heuristica.
    } else if (matchingProducts.length > 0) {
      // User mentioned specific product(s) - include only those
      productContext = matchingProducts.map(p => 
        `${p.name} - ${p.price || "Consultar precio"}${p.comboQty ? `\nCOMBO: ${p.comboQty} por ${p.comboPrice || "Consultar"}` : ""}\n${p.description || ""}\n${getProductImageContext(p)}`
      ).join("\n\n");
      productInContext = matchingProducts[0];
    } else {
      // Check if it's a follow-up question about a product mentioned earlier
      const historyProduct = findProductInHistory(recentMessages, allProducts);
      if (historyProduct) {
        productContext = `${historyProduct.name} - ${historyProduct.price || "Consultar precio"}${historyProduct.comboQty ? `\nCOMBO: ${historyProduct.comboQty} por ${historyProduct.comboPrice || "Consultar"}` : ""}\n${historyProduct.description || ""}\n${getProductImageContext(historyProduct)}`;
        productInContext = historyProduct;
      } else if (isCatalogQuery(userMessage)) {
        // General product query without specific product - show list
        if (allProducts.length > 0) {
          productContext = "PRODUCTOS DISPONIBLES:\n" + allProducts.map(p => 
            `• ${p.name} - ${p.price || "Consultar"}`
          ).join("\n");
        } else if (catalog) {
          productContext = catalog.substring(0, 1500);
        }
      } else {
        // Sin producto detectado y sin anuncio: dar TODOS los productos para que la IA
        // pueda preguntar o detectar el correcto, en vez de asumir uno fijo (Berberina).
        if (allProducts.length > 0) {
          productContext = allProducts.map(p =>
            `${p.name} - ${p.price || "Consultar precio"}${p.comboQty ? `\nCOMBO: ${p.comboQty} por ${p.comboPrice || "Consultar"}` : ""}\n${p.description || ""}\n${getProductImageContext(p)}`
          ).join("\n\n");
        } else if (catalog) {
          productContext = catalog.substring(0, 1500);
        }
      }
    }

    // Get previous messages for context (configurable, default 3)
    const historyCount = settings.conversationHistory || 3;
    const conversationHistory = recentMessages
      .slice(-(historyCount + 1), -1)
      .map((m) => ({
        role: m.direction === "in" ? "user" : "assistant",
        content: m.text || `[${m.type}]`,
      })) as Array<{ role: "user" | "assistant"; content: string }>;

    const resolvedAdvisorName = (advisorName || "").trim() || "Isabella";
    const promptTemplate = settings.systemPrompt || "Eres un asistente de ventas amigable.";
    const overridePrompt = typeof systemPromptOverride === "string" ? systemPromptOverride.trim() : "";
    const effectivePromptTemplate = overridePrompt || promptTemplate;
    let instructions = effectivePromptTemplate
      .replace(/\{\{\s*AGENT_NAME\s*\}\}/gi, resolvedAdvisorName)
      .replace(/\{\{\s*NOMBRE_AGENTE\s*\}\}/gi, resolvedAdvisorName);
    // Backward-compatible safety: if old prompt hardcodes "Isabella", map it to the active advisor.
    if (resolvedAdvisorName.toLowerCase() !== "isabella") {
      instructions = instructions
        .replace(/\bsoy\s+isabella\b/gi, `soy ${resolvedAdvisorName}`)
        .replace(/\bme\s+llamo\s+isabella\b/gi, `me llamo ${resolvedAdvisorName}`)
        .replace(/\bisabella\b/gi, resolvedAdvisorName);
    }
    
    const learnedRulesContext = learnedRules.length > 0 
      ? "\n=== REGLAS APRENDIDAS ===\n" + learnedRules.map(r => `- ${r.rule}`).join("\n")
      : "";
    
    // Build system prompt
    const systemPrompt = `NOMBRE DE ASESORA PARA ESTA CONVERSACION: ${resolvedAdvisorName}
REGLA INMUTABLE: Si te presentas o mencionas nombre de asesora, usa SIEMPRE "${resolvedAdvisorName}".
Solo usa "Isabella" cuando el nombre asignado sea exactamente Isabella.
REGLA LOGISTICA INMUTABLE:
- Nunca niegues envio por ciudad o provincia.
- Si la ciudad NO esta habilitada para pago al recibir, SI confirmas envio por transportadora/flota/trufi.
- "No habilitada para pago al recibir" NO significa "sin envio".

${instructions}

=== REGLAS ===
- Responde en 2-5 líneas máximo
- Máximo 2 preguntas por respuesta
- Tono humano y cálido
    - Para enviar imagen usa: [IMAGEN: url]
- No uses botones ni listas interactivas ([BOTONES:] / [LISTA:]). Si el cliente debe elegir entre opciones, escríbelas como una lista simple con viñetas (•) dentro del texto.
- IMPORTANTE: Cuando el cliente confirme el pedido con TODOS los datos requeridos según la modalidad de envío, escribe [PEDIDO_LISTO] al final de tu respuesta para marcar que hay un pedido listo para entregar.
- Para ciudades con delivery, un pedido está listo cuando tienes: producto, cantidad, nombre y dirección de entrega o ubicación GPS.
- Para ciudades, pueblos o departamentos sin delivery que se atienden por encomienda/transportadora, un pedido está listo cuando tienes: producto, cantidad, nombre y ciudad, pueblo o departamento de destino. En estos casos NO exijas dirección ni ubicación GPS.
- COTIZACION DE ENVIO: si el cliente ya envió su ubicación (GPS o dirección/referencia) y el costo del envío debe calcularse por distancia, escribe [COTIZAR_ENVIO] al final de tu respuesta. En ese caso NO confirmes el método, NO confirmes que es gratis y NO des ningún monto; solo agradece la ubicación en una línea.
- Si el cliente pregunta el costo del envío y todavía NO dio su ubicación, pídesela (GPS o dirección/referencia). Nunca inventes costos de envío.
- Si NO puedes responder la pregunta con la información disponible, escribe exactamente [NECESITO_HUMANO] y no respondas nada más.
- Si el cliente pide que lo llamen, menciona llamada telefónica, o detectas que una llamada cerraría la venta (NEUROVENTA), escribe [LLAMAR] al final. Recuerda: ya tienes su número de WhatsApp, NO le pidas número.
${learnedRulesContext}
${productContext ? `\n=== PRODUCTOS ===\n${productContext}` : ""}`;

    // Build user message content - with or without image
    let userContent: any = userMessage;
    if (imageBase64) {
      // Vision format: array with text and image
      userContent = [
        { type: "text", text: userMessage || "El cliente envió esta imagen. Analízala y responde." },
        { 
          type: "image_url", 
          image_url: { 
            url: `data:${imageMimeType || "image/jpeg"};base64,${imageBase64}`,
            detail: "low" // Use low detail to save tokens
          } 
        }
      ];
    }

    const messages: any[] = [
      { role: "system", content: systemPrompt },
      ...conversationHistory,
      { role: "user", content: userContent },
    ];

    const configuredProvider = normalizeAiProvider(settings.aiProvider);
    const modelToUse = settings.model || getDefaultModelForProvider(configuredProvider);
    const maxTokensToUse = settings.maxTokens || 120;
    const temperatureToUse = (settings.temperature || 70) / 100; // Convert 0-100 to 0-1
    const shouldUseGemini = configuredProvider === "gemini" && !imageBase64;
    const shouldUseGroq = configuredProvider === "groq" && !imageBase64;
    const shouldUseDeepseek = configuredProvider === "deepseek" && !imageBase64;
    const shouldUseMuse = configuredProvider === "muse" && !imageBase64;

    let responseText = "";
    let tokensUsed = 0;
    let providerUsed: AiProvider = "openai";

    if ((configuredProvider === "gemini" || configuredProvider === "groq" || configuredProvider === "deepseek" || configuredProvider === "muse") && imageBase64) {
      console.log(`[AI] ${configuredProvider} selected but image input detected. Falling back to OpenAI for vision.`);
    }

    if (shouldUseMuse) {
      try {
        const museResult = await requestMuseCompletion({
          model: modelToUse,
          messages,
          maxTokens: maxTokensToUse,
          temperature: temperatureToUse,
        });
        if (!museResult.responseText || !museResult.responseText.trim()) {
          throw new Error("Muse Spark devolvio una respuesta vacia");
        }
        responseText = museResult.responseText;
        tokensUsed = museResult.tokensUsed;
        providerUsed = museResult.providerUsed;
      } catch (museError) {
        console.error("[AI] Muse Spark failed. Falling back to OpenAI:", museError);
        const openAiResult = await requestOpenAiCompletion({
          model: getDefaultModelForProvider("openai"),
          messages,
          maxTokens: maxTokensToUse,
          temperature: temperatureToUse,
        });
        responseText = openAiResult.responseText;
        tokensUsed = openAiResult.tokensUsed;
        providerUsed = openAiResult.providerUsed;
      }
    } else if (shouldUseDeepseek) {
      try {
        const deepseekResult = await requestDeepSeekCompletion({
          model: modelToUse,
          messages,
          maxTokens: maxTokensToUse,
          temperature: temperatureToUse,
        });
        if (!deepseekResult.responseText || !deepseekResult.responseText.trim()) {
          throw new Error("DeepSeek devolvio una respuesta vacia");
        }
        responseText = deepseekResult.responseText;
        tokensUsed = deepseekResult.tokensUsed;
        providerUsed = deepseekResult.providerUsed;
      } catch (deepseekError) {
        console.error("[AI] DeepSeek failed. Falling back to OpenAI:", deepseekError);
        const openAiResult = await requestOpenAiCompletion({
          model: getDefaultModelForProvider("openai"),
          messages,
          maxTokens: maxTokensToUse,
          temperature: temperatureToUse,
        });
        responseText = openAiResult.responseText;
        tokensUsed = openAiResult.tokensUsed;
        providerUsed = openAiResult.providerUsed;
      }
    } else if (shouldUseGroq) {
      try {
        const groqResult = await requestGroqCompletion({
          model: modelToUse,
          messages,
          maxTokens: maxTokensToUse,
          temperature: temperatureToUse,
        });
        responseText = groqResult.responseText;
        tokensUsed = groqResult.tokensUsed;
        providerUsed = groqResult.providerUsed;
      } catch (groqError) {
        console.error("[AI] Groq failed. Falling back to OpenAI:", groqError);
        const openAiResult = await requestOpenAiCompletion({
          model: getDefaultModelForProvider("openai"),
          messages,
          maxTokens: maxTokensToUse,
          temperature: temperatureToUse,
        });
        responseText = openAiResult.responseText;
        tokensUsed = openAiResult.tokensUsed;
        providerUsed = openAiResult.providerUsed;
      }
    } else if (shouldUseGemini) {
      try {
        const geminiResult = await requestGeminiCompletion({
          model: modelToUse,
          systemPrompt,
          conversationHistory,
          userMessage,
          maxTokens: maxTokensToUse,
          temperature: temperatureToUse,
        });
        responseText = geminiResult.responseText;
        tokensUsed = geminiResult.tokensUsed;
        providerUsed = geminiResult.providerUsed;
      } catch (geminiError) {
        console.error("[AI] Gemini failed. Falling back to OpenAI:", geminiError);
        const openAiResult = await requestOpenAiCompletion({
          model: getDefaultModelForProvider("openai"),
          messages,
          maxTokens: maxTokensToUse,
          temperature: temperatureToUse,
        });
        responseText = openAiResult.responseText;
        tokensUsed = openAiResult.tokensUsed;
        providerUsed = openAiResult.providerUsed;
      }
    } else {
      const openAiResult = await requestOpenAiCompletion({
        model: configuredProvider === "openai" ? modelToUse : getDefaultModelForProvider("openai"),
        messages,
        maxTokens: maxTokensToUse,
        temperature: temperatureToUse,
      });
      responseText = openAiResult.responseText;
      tokensUsed = openAiResult.tokensUsed;
      providerUsed = openAiResult.providerUsed;
    }

    // Extract image URL if present
    const imageMatch = responseText.match(/\[IMAGEN:\s*(https?:\/\/[^\s\]]+)\]?/i);
    let imageUrl: string | undefined;
    let cleanResponse = responseText;
    
    if (imageMatch) {
      imageUrl = resolvePublicImageUrl(imageMatch[1]);
      cleanResponse = cleanResponse.replace(imageMatch[0], "").trim();
    }

    // Check if order is ready (AI detected complete order with all data)
    const orderReady = cleanResponse.includes("[PEDIDO_LISTO]");
    if (orderReady) {
      cleanResponse = cleanResponse.replace(/\[PEDIDO_LISTO\]/gi, "").trim();
      console.log("=== ORDER READY DETECTED ===", { conversationId });
    }

    // Check if AI needs human help
    const needsHuman = cleanResponse.includes("[NECESITO_HUMANO]");
    if (needsHuman) {
      cleanResponse = cleanResponse.replace(/\[NECESITO_HUMANO\]/gi, "").trim();
      console.log("=== NEEDS HUMAN ATTENTION ===", { conversationId });
    }

    // Check if should call (NEUROVENTA or explicit request)
    const shouldCall = cleanResponse.includes("[LLAMAR]");
    if (shouldCall) {
      cleanResponse = cleanResponse.replace(/\[LLAMAR\]/gi, "").trim();
      console.log("=== SHOULD CALL DETECTED ===", { conversationId });
    }

    const isCandidate = cleanResponse.includes("[CANDIDATA]");
    if (isCandidate) {
      cleanResponse = cleanResponse.replace(/\[CANDIDATA\]/gi, "").trim();
      console.log("=== CANDIDATE DETECTED ===", { conversationId });
    }

    // Shipping quote: the client already sent a location and a human must price the delivery.
    const cotizarEnvio = cleanResponse.includes("[COTIZAR_ENVIO]");
    if (cotizarEnvio) {
      cleanResponse = cleanResponse.replace(/\[COTIZAR_ENVIO\]/gi, "").trim();
      console.log("=== SHIPPING QUOTE NEEDED ===", { conversationId });
    }

    storage.createAiLog({
      conversationId,
      userMessage,
      aiResponse: `[${providerUsed}] ${responseText}`,
      tokensUsed,
      success: true,
    }).catch(err => console.error("AI log error:", err));

    return { response: needsHuman ? "" : cleanResponse, imageUrl: needsHuman ? undefined : imageUrl, tokensUsed, orderReady, needsHuman, shouldCall, isCandidate, cotizarEnvio };
  } catch (error: any) {
    console.error("AI Error:", error);
    
    await storage.createAiLog({
      conversationId,
      userMessage,
      aiResponse: null,
      tokensUsed: 0,
      success: false,
      error: error.message,
    });

    return null;
  }
}

// Genera el comprobante de entrega leyendo la conversacion. Usa un prompt DEDICADO
// (sin el prompt de ventas) y un modelo confiable para devolver el formato exacto.
export async function generateDeliveryComprobante(params: {
  conversationText: string;
  advisorName?: string | null;
  waId: string;
  contactName?: string | null;
}): Promise<string | null> {
  try {
    const hoy = new Date().toLocaleDateString("es-BO", {
      weekday: "long",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
    const advisor = (params.advisorName || "").trim() || "Isabella";

    const systemPrompt = [
      "Eres un asistente que SOLO extrae datos de una conversacion de WhatsApp y devuelve un comprobante de entrega.",
      "Reglas obligatorias:",
      "- Lee TODA la conversacion y usa los datos reales que aparezcan en ella (nombre, ciudad/departamento, direccion/ubicacion, producto, precio, pago, fecha/hora).",
      "- Devuelve UNICAMENTE el comprobante con el formato pedido. No saludes, no expliques, no resumas, no agregues texto extra.",
      "- NO uses tokens como [PEDIDO_LISTO] ni [NECESITO_HUMANO].",
      '- Si un dato realmente no aparece en la conversacion, escribe exactamente "Por confirmar". No inventes.',
    ].join("\n");

    const instruction = [
      `Hoy es ${hoy} (Bolivia).`,
      `Numero de WhatsApp del cliente: ${params.waId}.`,
      params.contactName ? `Nombre en la agenda: ${params.contactName}.` : "",
      "",
      "Genera el comprobante con EXACTAMENTE este formato (respeta las lineas):",
      "DELIVERY: <dia y fecha de entrega; si no se menciono, escribe la fecha de hoy>",
      `Vendedor: ${advisor}`,
      "Producto: <producto>",
      "",
      "1) Nombre: <nombre completo del cliente>",
      "2) Telefono:",
      ` wa.me/${params.waId}`,
      "3) Ciudad/Departamento:",
      "<ciudad o departamento de destino segun la conversacion; si no aparece, Por confirmar>",
      "4) GPS y descripcion:",
      "<si hay coordenadas usa https://www.google.com/maps?q=LAT,LON ; si no, la direccion o referencia>",
      "5) Hora de la entrega:",
      "<hora mencionada; si no, Por confirmar>",
      "6) Metodo de pago:",
      "<efectivo / QR / pago al recibir / otro>",
      "7) Unidades a entregar:",
      " <producto y cantidad> (<precio unitario> Bs)",
      "",
      "TOTAL <monto total> BS",
    ].filter(Boolean).join("\n");

    // Usa el proveedor de IA configurado (DeepSeek/Groq/Muse/Gemini) con fallback a
    // OpenAI, en vez de depender siempre de OpenAI. Asi el comprobante sigue
    // funcionando aunque la cuenta de OpenAI se quede sin creditos.
    const text = (
      await generatePlainAiText(
        systemPrompt,
        `CONVERSACION:\n${params.conversationText}\n\n${instruction}`,
        { maxTokens: 800, temperature: 0.2 },
      )
    ).trim();
    return text || null;
  } catch (error) {
    console.error("[DeliveryNotify] Error generando comprobante con IA:", error);
    return null;
  }
}
