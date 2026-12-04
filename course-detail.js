/* STAR VISUALS — enrolled course detail / lesson library */
(() => {
  const courseId = new URLSearchParams(location.search).get('id');
  const titleEl = document.getElementById('courseDetailTitle');
  const descriptionEl = document.getElementById('courseDetailDescription');
  const statusEl = document.getElementById('courseDetailStatus');
  const lessonsEl = document.getElementById('courseLessons');
  const introEl = document.getElementById('lessonIntro');
  const enrollBtn = document.getElementById('courseEnrollBtn');
  let course = null;
  let currentSession = null;
  let enrolled = false;

  const escape = value => String(value ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));

  function coursePrice() {
    return Number(course?.price_inr ?? course?.price ?? 0);
  }

  function courseActionLabel() {
    const amount = coursePrice();
    return amount > 0 ? 'Pay ₹' + amount.toLocaleString('en-IN') + ' →' : 'Join course →';
  }

  function setStatus(message, error = false) {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.classList.toggle('error', error);
  }

  function showState(message, error = false) {
    if (!lessonsEl) return;
    lessonsEl.innerHTML = `<div class="course-lesson-state${error ? ' error' : ''}">${escape(message)}</div>`;
  }

  async function getSession() {
    if (!window.db) return null;
    if (typeof getCurrentSession === 'function') return getCurrentSession();
    const { data, error } = await window.db.auth.getSession();
    if (error) console.error('Course auth session error:', error);
    return data?.session || null;
  }

  function openLesson(lessonId) {
    const url = new URL('lesson.html', location.href);
    url.searchParams.set('id', lessonId);
    location.href = url.href;
  }

  function lessonMarkup(lesson, index) {
    const title = escape(lesson.title || `Lesson ${index + 1}`);
    const order = String(Number(lesson.lesson_order || index + 1)).padStart(2, '0');
    const type = escape(lesson.content_type === 'video' ? 'Video lecture' : (lesson.content_type || 'Lesson'));
    const hasVideo = lesson.content_type === 'video' || Boolean(lesson.file_path && /\.(mp4|m4v|mov|webm|ogg)$/i.test(lesson.file_path));
    const label = hasVideo ? 'Watch lecture →' : 'Open lesson →';
    return `<article class="course-lesson-card course-lesson-card-clickable" data-lesson-id="${escape(lesson.id)}"><div class="course-lesson-head"><div><span class="lesson-number">${order}</span><div><span class="lesson-type">${type}</span><h3>${title}</h3></div></div><span class="lesson-arrow">↗</span></div><p class="lesson-card-note">${hasVideo ? 'Video lecture with course materials.' : 'Lesson content and downloadable materials.'}</p><button class="outline-btn lesson-open-btn" type="button" data-open-lesson="${escape(lesson.id)}">${label}</button></article>`;
  }

  async function updateEnrollmentState() {
    currentSession = await getSession();
    if (!enrollBtn) return false;
    if (!currentSession?.user) {
      enrolled = false;
      enrollBtn.textContent = 'Log in to join →';
      enrollBtn.dataset.enrolled = 'false';
      return false;
    }
    const { data, error } = await window.db.from('enrollments').select('id').eq('user_id', currentSession.user.id).eq('course_id', course.id).maybeSingle();
    if (error) {
      console.error('Enrollment check error:', error);
      enrolled = false;
      enrollBtn.textContent = courseActionLabel();
      enrollBtn.dataset.enrolled = 'false';
      return false;
    }
    enrolled = Boolean(data);
    enrollBtn.textContent = enrolled ? 'Enrolled ✓' : courseActionLabel();
    enrollBtn.dataset.enrolled = enrolled ? 'true' : 'false';
    return enrolled;
  }

  async function loadRazorpayCheckout() {
    if (window.Razorpay) return;
    if (window.__starVisualsRazorpayLoader) return window.__starVisualsRazorpayLoader;
    window.__starVisualsRazorpayLoader = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => window.Razorpay ? resolve() : reject(new Error('Razorpay checkout could not be initialized.'));
      script.onerror = () => reject(new Error('Could not load the secure payment checkout. Please try again.'));
      document.head.appendChild(script);
    });
    return window.__starVisualsRazorpayLoader;
  }

  async function callCourseFunction(name, body) {
    const { data, error } = await window.db.functions.invoke(name, { body });
    if (error) {
      console.error(name + ' error:', error);
      let payload = data;
      try {
        if (error.context && typeof error.context.json === 'function') payload = await error.context.json();
      } catch (_) {}
      const requestError = new Error(payload?.error || data?.error || error.message || 'The request could not be completed.');
      requestError.pendingCapture = payload?.pendingCapture === true;
      throw requestError;
    }
    if (data?.error) throw new Error(data.error);
    return data || {};
  }

  async function enrollFreeCourse() {
    const result = await callCourseFunction('enroll-free-course', { courseId: course.id });
    if (!result.enrolled) throw new Error('The free enrollment could not be confirmed.');
    enrolled = true;
    enrollBtn.dataset.enrolled = 'true';
    enrollBtn.textContent = 'Enrolled ✓';
    setStatus('Enrollment successful. Your course content is now unlocked.');
    await loadLessons();
  }

  async function startPaidCourseCheckout() {
    const order = await callCourseFunction('create-commerce-payment', {
      itemType: 'course',
      itemId: course.id
    });
    if (order.alreadyEnrolled) {
      enrolled = true;
      enrollBtn.dataset.enrolled = 'true';
      enrollBtn.textContent = 'Enrolled ✓';
      await loadLessons();
      return;
    }
    if (!order.providerOrderId || !order.keyId || !order.amount) {
      throw new Error('The payment order was incomplete. Please try again.');
    }

    await loadRazorpayCheckout();
    setStatus('Complete your secure payment in the Razorpay window.');
    const checkout = new window.Razorpay({
      key: order.keyId,
      amount: order.amount,
      currency: order.currency || 'INR',
      name: 'STAR VISUALS',
      description: order.courseTitle || course.title,
      order_id: order.providerOrderId,
      prefill: { email: order.email || '' },
      theme: { color: '#8b5cf6' },
      modal: {
        ondismiss: () => {
          if (!enrolled) {
            enrollBtn.disabled = false;
            enrollBtn.textContent = courseActionLabel();
            setStatus('Checkout closed. Your course has not been unlocked.');
          }
        }
      },
      handler: async response => {
        enrollBtn.disabled = true;
        enrollBtn.textContent = 'Verifying payment…';
        setStatus('Payment received. Verifying with Razorpay…');
        try {
          const verified = await callCourseFunction('verify-commerce-payment', {
            orderId: order.orderId,
            razorpayOrderId: response.razorpay_order_id,
            razorpayPaymentId: response.razorpay_payment_id,
            razorpaySignature: response.razorpay_signature
          });
          if (!verified.verified) throw new Error(verified.error || 'Payment could not be verified.');
          enrolled = true;
          enrollBtn.dataset.enrolled = 'true';
          enrollBtn.textContent = 'Enrolled ✓';
          setStatus('Payment verified. Your course is now unlocked.');
          await loadLessons();
        } catch (error) {
          console.error('Course payment verification failed:', error);
          setStatus(error.pendingCapture
            ? 'Payment is awaiting capture confirmation. Do not pay again. Refresh this page shortly; your enrollment will unlock after confirmation.'
            : 'Payment confirmation could not be completed. Do not retry payment yet. Refresh this page shortly or contact Star Visuals.', true);
          enrollBtn.disabled = true;
          enrollBtn.textContent = 'Payment confirmation pending…';
        }
      }
    });
    checkout.on('payment.failed', response => {
      const message = response?.error?.description || 'Payment was not completed. You can try again.';
      setStatus(message, true);
      enrollBtn.disabled = false;
      enrollBtn.textContent = 'Pay ₹' + coursePrice().toLocaleString('en-IN') + ' →';
    });
    checkout.open();
  }

  async function enrollCourse() {
    if (!course || !window.db || !enrollBtn) return;
    currentSession = await getSession();
    if (!currentSession?.user) {
      const returnTo = location.pathname + location.search;
      location.href = 'login.html?returnTo=' + encodeURIComponent(returnTo);
      return;
    }
    if (enrollBtn.dataset.enrolled === 'true') {
      enrolled = true;
      await loadLessons();
      return;
    }

    enrollBtn.disabled = true;
    enrollBtn.textContent = 'Preparing…';
    try {
      const amount = coursePrice();
      if (!Number.isFinite(amount) || amount < 0) throw new Error('This course has an invalid price. Please contact Star Visuals.');
      if (amount === 0) {
        await enrollFreeCourse();
        enrollBtn.disabled = false;
      } else {
        await startPaidCourseCheckout();
        if (enrolled) enrollBtn.disabled = false;
      }
    } catch (error) {
      console.error('Course enrollment failed:', error);
      setStatus(error.message || 'Could not start course enrollment.', true);
      enrollBtn.disabled = false;
      enrollBtn.textContent = coursePrice() > 0
        ? courseActionLabel()
        : courseActionLabel();
    }
  }

  async function loadLessons() {
    if (!course || !window.db) return;
    if (!enrolled) {
      showState('Join this course to unlock its lectures and materials.');
      return;
    }
    showState('Loading your lessons…');
    const { data, error } = await window.db.from('course_lessons')
      .select('id,title,lesson_order,content_type,file_path,external_url,published,created_at')
      .eq('course_id', course.id)
      .eq('published', true)
      .order('lesson_order', { ascending: true })
      .order('created_at', { ascending: true });
    console.log('COURSE LESSONS:', data);
    console.log('LESSON ERROR:', error);
    if (error) {
      console.error('Lesson query failed:', error);
      showState(error.message || 'Unable to load your lessons.', true);
      setStatus('Course loaded, but your lessons could not be read.', true);
      return;
    }
    if (!data?.length) {
      showState('No lessons have been published for this course yet.');
      setStatus('No published lessons yet.');
      return;
    }
    lessonsEl.innerHTML = data.map(lessonMarkup).join('');
    setStatus(`${data.length} published lesson${data.length === 1 ? '' : 's'} available.`);
  }

  async function loadCourse() {
    if (!courseId) {
      titleEl.textContent = 'Course not found';
      descriptionEl.textContent = 'This page needs a course ID in the URL.';
      setStatus('Missing course ID.', true);
      showState('Go back to Courses and choose a course.', true);
      if (enrollBtn) enrollBtn.hidden = true;
      return;
    }
    if (!window.db) {
      setStatus('Supabase is not connected.', true);
      showState('Connect Supabase before loading course content.', true);
      return;
    }

    setStatus('Loading course…');
    const { data, error } = await window.db.from('courses')
      .select('id,title,description,duration,delivery,price_inr,price,slug,category')
      .eq('id', courseId).maybeSingle();
    if (error) {
      console.error('Course load error:', error);
      setStatus('Could not load this course.', true);
      showState(error.message || 'Supabase could not load the course.', true);
      return;
    }
    if (!data) {
      setStatus('Course not found.', true);
      titleEl.textContent = 'Course not found';
      descriptionEl.textContent = 'The course ID in this URL does not match a course.';
      showState('Return to Courses and choose another course.', true);
      if (enrollBtn) enrollBtn.hidden = true;
      return;
    }

    course = data;
    document.title = `Star Visuals | ${course.title}`;
    const canonical=document.querySelector('link[rel="canonical"]');
    if(canonical)canonical.href=`https://starvisual.in/course-detail.html?id=${encodeURIComponent(course.id)}`;
    titleEl.textContent = course.title;
    descriptionEl.textContent = course.description || 'Practical lessons and projects from STAR VISUALS.';
    introEl.textContent = `${course.duration || 'Course'} · ${course.delivery || 'STAR VISUALS'} — join the course to unlock its lectures and materials.`;
    await updateEnrollmentState();
    await loadLessons();
  }

  lessonsEl?.addEventListener('click', event => {
    const button = event.target.closest('[data-open-lesson]');
    const card = event.target.closest('[data-lesson-id]');
    const id = button?.dataset.openLesson || card?.dataset.lessonId;
    if (id && enrolled) openLesson(id);
  });

  enrollBtn?.addEventListener('click', enrollCourse);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',loadCourse,{once:true});
  else loadCourse();
})();
