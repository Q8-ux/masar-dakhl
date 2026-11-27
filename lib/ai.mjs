const prompts = {
  titles: ({ topic, audience = 'الجمهور العربي', notes = '' }) => `أنت رئيس تحرير قناة يوتيوب عربية. اقترح 12 عنواناً أصلياً عالي الوضوح لموضوع: ${topic}. الجمهور: ${audience}. تجنب التضليل والنسخ الحرفي، واشرح زاوية كل عنوان بسطر قصير. ملاحظات: ${notes}`,
  script: ({ topic, title = '', duration = 8, notes = '' }) => `اكتب نص فيديو يوتيوب عربي أصلي مدته التقريبية ${duration} دقائق عن: ${topic}. العنوان: ${title}. ابدأ بخطاف صادق خلال أول 15 ثانية، ثم بنية واضحة، ومصادر أو مواضع تحقق عندما تكون هناك حقائق، وخاتمة تحفّز على تعليق ذي معنى. لا تنسخ أسلوب قناة بعينها ولا تختلق أرقاماً. ملاحظات: ${notes}`,
  description: ({ title, summary = '', keywords = '' }) => `اكتب وصف يوتيوب عربي احترافي للفيديو «${title}». الملخص: ${summary}. الكلمات: ${keywords}. أدرج فصولاً مقترحة، إفصاحاً عن المواد الاصطناعية عند الحاجة، ووسوماً محدودة وذات صلة من دون حشو.` ,
  compliance: ({ script = '', sources = '' }) => `راجع النص التالي قبل نشره على يوتيوب. أعطني: 1) مخاطر حقوق النشر، 2) مخاطر المحتوى المعاد أو المصنّع بكثافة، 3) ادعاءات تحتاج مصدراً، 4) تعديلات عملية تجعل المحتوى أصلياً وأعلى قيمة. النص:\n${script}\nالمصادر/الأصول: ${sources}`,
  thumbnail: ({ title, audience = '' }) => `اقترح 5 مفاهيم أصلية لصورة مصغرة لفيديو بعنوان «${title}» للجمهور ${audience}. لكل مفهوم: التكوين، العنصر الرئيسي، كلمتان كحد أقصى على الصورة، الألوان، وسبب الجذب. لا تقلّد صورة قناة أخرى حرفياً.` ,
};

export async function generateText(config, task, input) {
  if (!prompts[task]) {
    const error = new Error('نوع التوليد غير مدعوم');
    error.status = 400;
    throw error;
  }
  if (!config.ai.baseUrl || !config.ai.apiKey || !config.ai.model) {
    const error = new Error('مزود الذكاء الاصطناعي غير مضبوط في إعدادات الخادم');
    error.status = 409;
    throw error;
  }
  const response = await fetch(`${config.ai.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.ai.apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: config.ai.model,
      temperature: task === 'compliance' ? 0.2 : 0.65,
      messages: [
        { role: 'system', content: 'أجب بالعربية الفصحى الواضحة. ميّز الحقائق عن التقديرات، ولا تعد بأرباح مضمونة.' },
        { role: 'user', content: prompts[task](input || {}) },
      ],
    }),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!response.ok) {
    const error = new Error(data?.error?.message || `تعذر الاتصال بمزود الذكاء الاصطناعي (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return { text: data.choices?.[0]?.message?.content || '', model: data.model || config.ai.model };
}

export async function generateVoice(config, text, voiceId) {
  const selectedVoice = voiceId || config.elevenlabs.voiceId;
  if (!config.elevenlabs.apiKey || !selectedVoice) {
    const error = new Error('مزود التعليق الصوتي غير مضبوط');
    error.status = 409;
    throw error;
  }
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(selectedVoice)}`, {
    method: 'POST',
    headers: {
      'xi-api-key': config.elevenlabs.apiKey,
      'content-type': 'application/json',
      accept: 'audio/mpeg',
    },
    body: JSON.stringify({
      text: String(text).slice(0, 5000),
      model_id: 'eleven_multilingual_v2',
      voice_settings: { stability: 0.55, similarity_boost: 0.75, style: 0.2, use_speaker_boost: true },
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`تعذر توليد الصوت (${response.status}): ${body.slice(0, 200)}`);
  }
  return response;
}
